// Value by state: one number while a state is on, another one while it is off.
// Made from the recipe "value-by-state" of https://github.com/ioBroker/ioBroker.recipes

/** The state that decides, for example the night */
const condition = {{condition}};
/** Where the number goes, for example the volume of announcements */
const target = {{target}};

const valueOn = {{valueOn}};
const valueOff = {{valueOff}};
/** What applies if the state is unknown: "on", "off" or "nothing" */
const ifUnknown: string = {{ifUnknown}};

async function apply(state: { val: unknown; q?: number } | null | undefined): Promise<void> {
    const known = typeof state?.val === 'boolean' && !state.q;
    const mode = known ? (state.val ? 'on' : 'off') : ifUnknown;
    if (mode === 'nothing') {
        return;
    }
    const value = mode === 'on' ? valueOn : valueOff;
    const current = await getStateAsync(target);
    if (current?.val !== value) {
        await setStateAsync(target, value);
    }
}

on({ id: condition, change: 'ne' }, event => void apply(event.state));
void getStateAsync(condition).then(apply);
