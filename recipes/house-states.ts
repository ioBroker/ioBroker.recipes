// House states: presence, night, guests and vacation, shared by all rules of the house.
// Made from the recipe "house-states" of https://github.com/ioBroker/ioBroker.recipes
//
// Every house state is a folder below `base`:
//   <state>.active            the result: true, false, or null if it is unknown. Rules read this one
//   <state>.why               where the result comes from, and how long an exception still lasts
//   <state>.switch            only without a source of its own: a switch that is the source
//   <state>.exception.mode    0 = no exception, 1 = on, 2 = off
//   <state>.exception.until   its end: "10:00" is the next 10 o'clock, or "2027-01-31 10:00"
//   <state>.exception.reason  a text for people
// `overview` shows all of it as an HTML table.
//
// The result is the exception while there is one, else the source, else unknown. The script never writes
// to a source, and results and exceptions are states of their own, so there are no loops.

type Kind = 'presence' | 'night' | 'guests' | 'vacation';
type Field = 'mode' | 'until' | 'reason';

interface HouseState {
    kind: Kind;
    name: { en: string; de: string };
    /** The state that leads, as chosen by the user; empty if there is none */
    source: string;
    /** What the switch is until somebody uses it, if there is no source; null is unknown */
    initial: boolean | null;
}

interface Exception {
    /** 0 = no exception, 1 = on, 2 = off */
    mode: number;
    /** Its end in milliseconds, 0 if none is set */
    until: number;
    reason: string;
}

/** Folder of the house states */
const base = String({{base}}).trim().replace(/\.+$/, '');
/** Length of an exception that was started without an end, in seconds */
const defaultLength = {{exceptionLength}};
/** The night by the clock, for a house without a source for it */
const nightStart = {{nightStart}};
const nightEnd = {{nightEnd}};

const houseStates: HouseState[] = [
    {
        kind: 'presence',
        name: { en: 'Presence', de: 'Anwesenheit' },
        source: {{#if presence}}{{presence}}{{else}}''{{/if}},
        initial: null,
    },
    {
        kind: 'night',
        name: { en: 'Night', de: 'Nachtruhe' },
        source: {{#if night}}{{night}}{{else}}''{{/if}},
        initial: null,
    },
    {
        kind: 'guests',
        name: { en: 'Guests', de: 'Gäste' },
        source: {{#if guests}}{{guests}}{{else}}''{{/if}},
        initial: false,
    },
    {
        kind: 'vacation',
        name: { en: 'Vacation', de: 'Urlaub' },
        source: {{#if vacation}}{{vacation}}{{else}}''{{/if}},
        initial: false,
    },
];

const TEXTS = {
    en: {
        on: 'on',
        off: 'off',
        unknown: 'unknown',
        until: 'exception until',
        left: 'left',
        clock: 'time of day',
        source: 'source',
        noValue: 'has no valid value',
    },
    de: {
        on: 'an',
        off: 'aus',
        unknown: 'unbekannt',
        until: 'Ausnahme bis',
        left: 'noch',
        clock: 'Uhrzeit',
        source: 'Quelle',
        noValue: 'hat keinen gültigen Wert',
    },
};

let language: 'en' | 'de' = 'en';

const exceptions: Record<Kind, Exception> = {
    presence: { mode: 0, until: 0, reason: '' },
    night: { mode: 0, until: 0, reason: '' },
    guests: { mode: 0, until: 0, reason: '' },
    vacation: { mode: 0, until: 0, reason: '' },
};

/** One thing after the other, so that two events at the same time cannot overtake each other */
let queue: Promise<void> = Promise.resolve();
function enqueue(job: () => Promise<void>): void {
    queue = queue.then(job).catch(error => log(`House states: ${error}`, 'error'));
}

/** The night follows the clock if there is no source for it, so it needs no switch */
const byClock = (state: HouseState): boolean => state.kind === 'night' && !state.source;
const sourceOf = (state: HouseState): string => state.source || `${base}.${state.kind}.switch`;
const exceptionId = (kind: Kind, field: Field): string => `${base}.${kind}.exception.${field}`;

const twoDigits = (value: number): string => String(value).padStart(2, '0');

function formatTime(time: number): string {
    const d = new Date(time);
    const day = `${d.getFullYear()}-${twoDigits(d.getMonth() + 1)}-${twoDigits(d.getDate())}`;
    return `${day} ${twoDigits(d.getHours())}:${twoDigits(d.getMinutes())}`;
}

/** Reads "10:00" (the next one after `now`) or "2027-01-31 10:00"; 0 if it is something else */
function parseTime(text: unknown, now: number): number {
    const match = /^(?:(\d{4})-(\d{1,2})-(\d{1,2})[ T]+)?(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(String(text ?? '').trim());
    if (!match) {
        return 0;
    }
    const [year, month, day, hour, minute] = match.slice(1).map(Number);
    if (hour > 23 || minute > 59) {
        return 0;
    }
    if (match[1]) {
        const date = new Date(year, month - 1, day, hour, minute);
        // the 31st of April would silently become the 1st of May
        return date.getMonth() === month - 1 && date.getDate() === day ? date.getTime() : 0;
    }
    const date = new Date(now);
    date.setHours(hour, minute, 0, 0);
    if (date.getTime() <= now) {
        date.setDate(date.getDate() + 1);
        date.setHours(hour, minute, 0, 0);
    }
    return date.getTime();
}

/** The end of an exception that was started without one, on a full minute */
const defaultEnd = (start: number): number => Math.ceil((start + defaultLength * 1000) / 60_000) * 60_000;

function isNightByClock(now: number): boolean {
    const date = new Date(now);
    const time = `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
    return nightStart <= nightEnd
        ? time >= nightStart && time < nightEnd
        : time >= nightStart || time < nightEnd;
}

/** true or false, or null for everything that is no reliable answer */
async function readSource(state: HouseState, now: number): Promise<boolean | null> {
    if (byClock(state)) {
        return isNightByClock(now);
    }
    const current = await getStateAsync(sourceOf(state));
    if (!current || current.q) {
        return null;
    }
    if (current.val === true || current.val === 1) {
        return true;
    }
    return current.val === false || current.val === 0 ? false : null;
}

async function write(id: string, value: string | number | boolean | null): Promise<void> {
    const current = await getStateAsync(id);
    if (!current || current.val !== value || !current.ack) {
        await setStateAsync(id, value, true);
    }
}

/** Puts an exception into its states, so that it survives a restart and everybody sees what applies */
async function saveException(kind: Kind): Promise<void> {
    const { mode, until, reason } = exceptions[kind];
    await write(exceptionId(kind, 'until'), until ? formatTime(until) : '');
    await write(exceptionId(kind, 'reason'), reason);
    await write(exceptionId(kind, 'mode'), mode);
}

function explain(state: HouseState, value: boolean | null, now: number): string {
    const texts = TEXTS[language];
    const { mode, until, reason } = exceptions[state.kind];
    if (mode) {
        const minutes = Math.ceil((until - now) / 60_000);
        const rest = `${Math.floor(minutes / 60)}:${twoDigits(minutes % 60)} h`;
        const left = language === 'de' ? `${texts.left} ${rest}` : `${rest} ${texts.left}`;
        return `${texts.until} ${formatTime(until)} (${left})${reason ? `: ${reason}` : ''}`;
    }
    if (byClock(state)) {
        return `${texts.clock} (${nightStart}–${nightEnd})`;
    }
    return `${texts.source} ${sourceOf(state)}${value === null ? ` ${texts.noValue}` : ''}`;
}

const escapeHtml = (text: string): string =>
    text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Ends what is over, works out all results, and explains them */
async function update(): Promise<void> {
    const now = Date.now();
    const texts = TEXTS[language];
    const rows: string[] = [];
    for (const state of houseStates) {
        const { until } = exceptions[state.kind];
        if (until && until <= now) {
            exceptions[state.kind] = { mode: 0, until: 0, reason: '' };
            await saveException(state.kind);
        }
        const { mode } = exceptions[state.kind];
        const value = mode ? mode === 1 : await readSource(state, now);
        const why = explain(state, value, now);
        await write(`${base}.${state.kind}.active`, value);
        await write(`${base}.${state.kind}.why`, why);
        const shown = value === null ? texts.unknown : value ? texts.on : texts.off;
        rows.push(`<tr><td>${state.name[language]}</td><td>${shown}</td><td>${escapeHtml(why)}</td></tr>`);
    }
    await write(`${base}.overview`, `<table>${rows.join('')}</table>`);
}

/** Somebody wrote to one of the states of an exception. The order of mode, end and reason does not matter */
async function onException(kind: Kind, field: Field, value: unknown): Promise<void> {
    const now = Date.now();
    const exception = exceptions[kind];
    if (field === 'reason') {
        exception.reason = String(value ?? '');
    } else if (field === 'until') {
        const until = parseTime(value, now);
        if (until > now) {
            exception.until = until;
        } else {
            log(`House states: "${value}" is no end for ${kind}: use 10:00 or ${formatTime(now + 86_400_000)}`, 'warn');
        }
    } else {
        const mode = Number(value);
        if (mode === 0) {
            exceptions[kind] = { mode: 0, until: 0, reason: '' };
        } else if (mode === 1 || mode === 2) {
            exception.mode = mode;
            if (exception.until <= now) {
                exception.until = defaultEnd(now);
            }
        } else {
            log(`House states: ${value} is no mode for ${kind}: use 0, 1 or 2`, 'warn');
        }
    }
    await saveException(kind);
    await update();
}

/** Creates what is missing; states that exist keep their value */
async function createStates(): Promise<void> {
    const readOnly = { read: true, write: false };
    const writable = { read: true, write: true };
    for (const state of houseStates) {
        const id = `${base}.${state.kind}`;
        const { en, de } = state.name;
        await createStateAsync(`${id}.active`, null, {
            name: { en: `${en} applies`, de: `${de} gilt` },
            type: 'boolean',
            role: 'indicator',
            ...readOnly,
        });
        await createStateAsync(`${id}.why`, '', {
            name: { en: `${en}: why`, de: `${de}: warum` },
            type: 'string',
            role: 'text',
            ...readOnly,
        });
        if (!state.source && !byClock(state)) {
            await createStateAsync(`${id}.switch`, state.initial, {
                name: { en: `${en}: switch`, de: `${de}: Schalter` },
                type: 'boolean',
                role: 'switch',
                ...writable,
            });
        }
        await createStateAsync(exceptionId(state.kind, 'mode'), 0, {
            name: { en: `${en}: exception`, de: `${de}: Ausnahme` },
            type: 'number',
            role: 'level.mode',
            min: 0,
            max: 2,
            states: language === 'de' ? { 0: 'keine', 1: 'an', 2: 'aus' } : { 0: 'none', 1: 'on', 2: 'off' },
            ...writable,
        });
        await createStateAsync(exceptionId(state.kind, 'until'), '', {
            name: { en: `${en}: end of the exception`, de: `${de}: Ende der Ausnahme` },
            type: 'string',
            role: 'text',
            ...writable,
        });
        await createStateAsync(exceptionId(state.kind, 'reason'), '', {
            name: { en: `${en}: reason for the exception`, de: `${de}: Grund der Ausnahme` },
            type: 'string',
            role: 'text',
            ...writable,
        });
    }
    await createStateAsync(`${base}.overview`, '', {
        name: { en: 'Overview of the house states', de: 'Übersicht der Hauszustände' },
        type: 'string',
        role: 'html',
        ...readOnly,
    });
}

/** Takes over the exceptions from before the restart, also those somebody entered in the meantime */
async function loadExceptions(): Promise<void> {
    for (const { kind } of houseStates) {
        const mode = await getStateAsync(exceptionId(kind, 'mode'));
        const until = await getStateAsync(exceptionId(kind, 'until'));
        const reason = await getStateAsync(exceptionId(kind, 'reason'));
        const exception = exceptions[kind];
        exception.mode = Number(mode?.val) === 1 || Number(mode?.val) === 2 ? Number(mode.val) : 0;
        // "10:00" means the one after it was written, not the one after this start
        exception.until = parseTime(until?.val, until?.ts);
        exception.reason = String(reason?.val ?? '');
        if (exception.mode && !exception.until) {
            exception.until = defaultEnd(mode.ts);
        }
        await saveException(kind);
    }
}

async function start(): Promise<void> {
    if (!/^0_userdata\.0(\.[^\s.*?[\]]+)+$/.test(base)) {
        log(`House states: the folder "${base}" must be below 0_userdata.0`, 'error');
        return;
    }
    if (houseStates.some(state => state.source.startsWith(`${base}.`))) {
        log(`House states: a source must not be below ${base}, that would be a loop`, 'error');
        return;
    }
    const config = await getObjectAsync('system.config');
    language = config?.common?.language === 'de' ? 'de' : 'en';
    await createStates();

    const targets = new Map<string, { kind: Kind; field: Field }>();
    for (const { kind } of houseStates) {
        for (const field of ['mode', 'until', 'reason'] as Field[]) {
            targets.set(exceptionId(kind, field), { kind, field });
        }
    }
    // this script writes with ack, everybody else without
    on({ id: [...targets.keys()], change: 'any', ack: false }, event => {
        const target = targets.get(event.id ?? '');
        if (target) {
            enqueue(() => onException(target.kind, target.field, event.state.val));
        }
    });
    on({ id: houseStates.filter(state => !byClock(state)).map(sourceOf), change: 'any' }, () => enqueue(update));
    // the clock: the night, the end of an exception and the time it still lasts
    schedule('* * * * *', () => enqueue(update));

    await loadExceptions();
    await update();
}

enqueue(start);
