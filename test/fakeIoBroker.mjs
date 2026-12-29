/**
 * A small stand-in for the script engine of ioBroker.javascript, to test what a recipe does: states,
 * on(), schedule('* * * * *') and a clock that only moves with advance().
 *
 * It knows only the functions of the script API the tested recipes use.
 */
import { mock } from 'node:test';
import ts from 'typescript';

import { readRecipes, RECIPES_DIR } from '../lib/catalog.mjs';
import { renderTemplate } from '../lib/template.mjs';
import { join } from 'node:path';

const MINUTE = 60_000;

/** Lets everything run that waits for a promise and not for the clock */
const settle = async () => {
    for (let i = 0; i < 20; i++) {
        await new Promise(resolve => setImmediate(resolve));
    }
};

export class FakeIoBroker {
    states = new Map();
    objects = new Map([['system.config', { common: { language: 'en' } }]]);
    /** Everything the scripts and the test wrote: { id, val, ack } */
    writes = [];
    logs = [];
    scripts = [];

    /** @param {string} start the local time the test starts at, like "2026-12-28 21:59" */
    constructor(start) {
        mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(start.replace(' ', 'T')).getTime() });
    }

    dispose() {
        mock.timers.reset();
    }

    /** Creates a state from outside, or writes to it; without ack like a user, with ack like a device */
    async set(id, val, { ack = true, q = 0 } = {}) {
        this.#write(id, val, ack, q);
        await settle();
    }

    get(id) {
        return this.states.get(id)?.val;
    }

    /** Moves the clock; the schedules run on every full minute */
    async advance(ms) {
        const end = Date.now() + ms;
        while (Date.now() < end) {
            const step = Math.min(end, (Math.floor(Date.now() / MINUTE) + 1) * MINUTE) - Date.now();
            mock.timers.tick(step);
            if (Date.now() % MINUTE === 0) {
                this.scripts.forEach(script => script.schedules.forEach(callback => callback()));
            }
            await settle();
        }
    }

    /** Moves the clock to a local time */
    async advanceTo(time) {
        await this.advance(new Date(time.replace(' ', 'T')).getTime() - Date.now());
    }

    /** Fills in a recipe and starts it; the result stops it again */
    async start(recipeId, values) {
        const [{ recipe }] = readRecipes([join(RECIPES_DIR, `${recipeId}.json`)]);
        const defaults = Object.fromEntries(Object.entries(recipe.inputs).map(([name, input]) => [name, input.default]));
        const code = renderTemplate(recipe.typescript, recipe.inputs, { ...defaults, ...values }, { format: 'js' });
        const { outputText } = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });

        const script = { handlers: [], schedules: [] };
        const api = this.#api(script);
        this.scripts.push(script);
        new Function(...Object.keys(api), outputText)(...Object.values(api));
        await settle();
        return () => this.scripts.splice(this.scripts.indexOf(script), 1);
    }

    #write(id, val, ack, q = 0) {
        const old = this.states.get(id);
        const now = Date.now();
        const state = { val, ack, q, ts: now, lc: old && old.val === val ? old.lc : now };
        this.states.set(id, state);
        this.writes.push({ id, val, ack });
        for (const { handlers } of this.scripts) {
            for (const { pattern, callback } of handlers) {
                const ids = [pattern.id].flat();
                if (
                    ids.includes(id) &&
                    (pattern.ack === undefined || pattern.ack === ack) &&
                    (pattern.change === 'any' || old?.val !== val)
                ) {
                    callback({ id, state, oldState: old });
                }
            }
        }
    }

    #api(script) {
        const setState = (id, val, ack = false) => {
            if (!this.states.has(id)) {
                throw new Error(`State "${id}" not found`);
            }
            this.#write(id, val, ack);
        };
        return {
            on: (pattern, callback) => script.handlers.push({ pattern, callback }),
            schedule: (cron, callback) => {
                if (cron !== '* * * * *') {
                    throw new Error(`The test does not know the schedule ${cron}`);
                }
                script.schedules.push(callback);
            },
            setState,
            setStateAsync: async (...args) => setState(...args),
            getStateAsync: async id => this.states.get(id) ?? { val: null, notExist: true },
            createStateAsync: async (id, val, common) => {
                if (!this.objects.has(id)) {
                    this.objects.set(id, { common });
                    this.#write(id, val, true);
                }
            },
            getObjectAsync: async id => this.objects.get(id),
            log: (text, level = 'info') => this.logs.push({ level, text }),
        };
    }
}
