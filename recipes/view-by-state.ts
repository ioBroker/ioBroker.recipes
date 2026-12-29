// View by state: vis-2 shows another view when a state changes.
// Made from the recipe "view-by-state" of https://github.com/ioBroker/ioBroker.recipes

/** The state that decides, for example the night */
const condition = {{condition}};
/** The state "control.command" of vis-2 */
const command = {{command}};
/** ID of the browser, or "*" for all of them */
const browser = {{browser}};

const viewOn = {{viewOn}};
const viewOff = {{viewOff}};
/** What happens if the state becomes unknown: "on", "off" or "nothing" */
const ifUnknown: string = {{ifUnknown}};

/** The view this script opened last: if the state was unknown for a moment, it does not open it again */
let shown = '';

on({ id: condition, change: 'ne' }, event => {
    const known = typeof event.state.val === 'boolean' && !event.state.q;
    const mode = known ? (event.state.val ? 'on' : 'off') : ifUnknown;
    const view = mode === 'on' ? viewOn : mode === 'off' ? viewOff : '';
    if (view && view !== shown) {
        shown = view;
        setState(command, JSON.stringify({ instance: browser, command: 'changeView', data: view }));
    }
});
