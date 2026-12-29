// Light on motion, dimmed at night.
// Made from the recipe "light-on-motion-at-night" of https://github.com/ioBroker/ioBroker.recipes

interface Lamp {
    /** Its level */
    level: string;
    /** Its switch; empty if it has none */
    power: string;
}

const motion = {{motion.ACTUAL}};
/** true at night, false by day */
const night = {{night}};
const lamps: Lamp[] = [
{{#each lights}}    { level: {{lights.SET}}, power: {{#if lights.ON_SET}}{{lights.ON_SET}}{{else}}''{{/if}} },
{{/each}}];

const dayLevel = {{dayLevel}};
const nightLevel = {{nightLevel}};
/** What applies if nobody knows whether it is night: "night", "day" or "nothing" */
const ifUnknown: string = {{ifUnknown}};
/** Seconds without motion until the lights go off */
const delay = {{delay}};

/** The lamps this script switched on; only those it switches off again */
const switchedOn = new Set<Lamp>();
let offTimer: ReturnType<typeof setTimeout> | undefined;

async function isOn(lamp: Lamp): Promise<boolean> {
    const state = await getStateAsync(lamp.power || lamp.level);
    return lamp.power ? state?.val === true : Number(state?.val) > 0;
}

/** The level that applies now, or null if the lights stay as they are */
async function currentLevel(): Promise<number | null> {
    const state = await getStateAsync(night);
    const known = typeof state?.val === 'boolean' && !state.q;
    const mode = known ? (state.val ? 'night' : 'day') : ifUnknown;
    return mode === 'night' ? nightLevel : mode === 'day' ? dayLevel : null;
}

async function lightsOn(): Promise<void> {
    const level = await currentLevel();
    if (level === null) {
        return;
    }
    for (const lamp of lamps) {
        // a lamp somebody else switched on keeps its level
        if (switchedOn.has(lamp) || !(await isOn(lamp))) {
            switchedOn.add(lamp);
            await setStateAsync(lamp.level, level);
            if (lamp.power) {
                await setStateAsync(lamp.power, true);
            }
        }
    }
}

async function lightsOff(): Promise<void> {
    for (const lamp of [...switchedOn]) {
        switchedOn.delete(lamp);
        if (lamp.power) {
            await setStateAsync(lamp.power, false);
        } else {
            await setStateAsync(lamp.level, 0);
        }
    }
}

on({ id: motion, change: 'ne' }, event => {
    clearTimeout(offTimer);
    if (event.state.val) {
        void lightsOn();
    } else {
        offTimer = setTimeout(() => void lightsOff(), delay * 1000);
    }
});
