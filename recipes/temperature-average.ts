// Average temperature: the mean of several sensors, written into one state.
// Made from the recipe "temperature-average" of https://github.com/ioBroker/ioBroker.recipes

/** The temperatures to average */
const sensors: string[] = [
{{#each sensors}}    {{sensors.ACTUAL}},
{{/each}}];

/** Where the average goes */
const target = {{target}};

/** Decimal places of the average */
const decimals = {{decimals}};

async function updateAverage(): Promise<void> {
    const values: number[] = [];
    for (const id of sensors) {
        const state = await getStateAsync(id);
        const value = state?.val === null || state?.val === undefined ? NaN : Number(state.val);
        if (Number.isFinite(value)) {
            values.push(value);
        }
    }
    if (!values.length) {
        log('None of the sensors has a temperature', 'warn');
        return;
    }
    const factor = Math.pow(10, decimals);
    const average = values.reduce((sum, value) => sum + value, 0) / values.length;
    await setStateAsync(target, Math.round(average * factor) / factor, true);
}

if (sensors.length) {
    on({ id: sensors, change: 'ne' }, () => updateAverage());
    void updateAverage();
} else {
    log('No temperature sensor was chosen', 'warn');
}
