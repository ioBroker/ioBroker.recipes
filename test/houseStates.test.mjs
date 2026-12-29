import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { FakeIoBroker } from './fakeIoBroker.mjs';

const BASE = '0_userdata.0.houseStates';
const HOUR = 3_600_000;
const user = { ack: false };

let io;
/** A new house; `values` are the inputs of the recipe */
async function house(start, values = {}, before = {}) {
    io = new FakeIoBroker(start);
    for (const [id, val] of Object.entries(before)) {
        await io.set(id, val);
    }
    return io.start('house-states', values);
}
const active = kind => io.get(`${BASE}.${kind}.active`);
const why = kind => io.get(`${BASE}.${kind}.why`);
const exception = (kind, field) => io.get(`${BASE}.${kind}.exception.${field}`);
const setException = (kind, field, val) => io.set(`${BASE}.${kind}.exception.${field}`, val, user);
const problems = () => io.logs.filter(({ level }) => level !== 'info');

afterEach(() => io.dispose());

describe('house-states: sources', () => {
    it('follows the clock at night if there is no source', async () => {
        await house('2026-12-28 21:58');
        assert.equal(active('night'), false);
        await io.advanceTo('2026-12-28 21:59');
        assert.equal(active('night'), false);
        await io.advanceTo('2026-12-28 22:00');
        assert.equal(active('night'), true);
        assert.equal(why('night'), 'time of day (22:00–06:00)');
        await io.advanceTo('2026-12-29 05:59');
        assert.equal(active('night'), true);
        await io.advanceTo('2026-12-29 06:00');
        assert.equal(active('night'), false);
        assert.ok(!io.states.has(`${BASE}.night.switch`), 'the clock needs no switch');
    });

    it('knows a night that does not include midnight', async () => {
        await house('2026-12-28 12:59', { nightStart: '13:00', nightEnd: '15:00' });
        assert.equal(active('night'), false);
        await io.advanceTo('2026-12-28 13:00');
        assert.equal(active('night'), true);
        await io.advanceTo('2026-12-28 15:00');
        assert.equal(active('night'), false);
    });

    it('follows the chosen sources, and creates no switch for them', async () => {
        await house('2026-12-28 23:00', { presence: 'a.0.home', night: 'a.0.night' }, { 'a.0.home': true, 'a.0.night': false });
        assert.equal(active('presence'), true);
        assert.equal(active('night'), false, 'the source decides, not the clock');
        await io.set('a.0.night', true);
        assert.equal(active('night'), true);
        assert.equal(why('night'), 'source a.0.night');
        assert.ok(!io.states.has(`${BASE}.presence.switch`));
        assert.ok(!io.states.has(`${BASE}.night.switch`));
        assert.ok(io.states.has(`${BASE}.guests.switch`));
    });

    it('has a switch where there is no source', async () => {
        await house('2026-12-28 12:00');
        assert.equal(active('guests'), false);
        await io.set(`${BASE}.guests.switch`, true, user);
        assert.equal(active('guests'), true);
        assert.equal(active('presence'), null, 'nobody told whether somebody is at home');
        await io.set(`${BASE}.presence.switch`, false, user);
        assert.equal(active('presence'), false);
    });

    it('calls a source unknown that is missing, empty or marked as bad', async () => {
        await house('2026-12-28 12:00', { presence: 'a.0.home' });
        assert.equal(active('presence'), null);
        assert.equal(why('presence'), 'source a.0.home has no valid value');
        await io.set('a.0.home', true);
        assert.equal(active('presence'), true);
        await io.set('a.0.home', false, { q: 0x42 });
        assert.equal(active('presence'), null, 'a lost phone is not an empty house');
        await io.set('a.0.home', null);
        assert.equal(active('presence'), null);
        await io.set('a.0.home', 'maybe');
        assert.equal(active('presence'), null);
        await io.set('a.0.home', 0);
        assert.equal(active('presence'), false);
    });

    it('keeps the states independent: guests during the night', async () => {
        await house('2026-12-28 23:00');
        await io.set(`${BASE}.guests.switch`, true, user);
        assert.equal(active('guests'), true);
        assert.equal(active('night'), true);
        assert.equal(active('vacation'), false);
    });
});

describe('house-states: exceptions', () => {
    it('survive a restart, and afterwards the source applies that changed in the meantime', async () => {
        const stop = await house('2026-12-28 20:00', { guests: 'a.0.guests' }, { 'a.0.guests': false });
        await setException('guests', 'reason', 'Grandma');
        await setException('guests', 'until', '10:00');
        await setException('guests', 'mode', 1);
        assert.equal(active('guests'), true);
        assert.equal(exception('guests', 'until'), '2026-12-29 10:00');
        assert.equal(why('guests'), 'exception until 2026-12-29 10:00 (14:00 h left): Grandma');

        await io.advanceTo('2026-12-28 23:00');
        stop();
        await io.advanceTo('2026-12-29 07:00');
        await io.start('house-states', { guests: 'a.0.guests' });
        assert.equal(active('guests'), true);
        assert.equal(why('guests'), 'exception until 2026-12-29 10:00 (3:00 h left): Grandma');

        await io.advanceTo('2026-12-29 09:59');
        assert.equal(active('guests'), true);
        // the source is updated under the exception and says something else than before it
        await io.set('a.0.guests', true);
        await io.advanceTo('2026-12-29 10:00');
        assert.equal(why('guests'), 'source a.0.guests');
        assert.equal(active('guests'), true);
        await io.set('a.0.guests', false);
        assert.equal(active('guests'), false);
        assert.deepEqual(['mode', 'until', 'reason'].map(field => exception('guests', field)), [0, '', '']);
    });

    it('end during a stop of the script', async () => {
        const stop = await house('2026-12-28 20:00');
        await setException('vacation', 'until', '21:00');
        await setException('vacation', 'mode', 1);
        stop();
        await io.advanceTo('2026-12-28 22:30');
        assert.equal(active('vacation'), true, 'nobody is there to end it');
        await io.start('house-states');
        assert.equal(active('vacation'), false);
        assert.equal(exception('vacation', 'mode'), 0);
    });

    it('entered while the script does not run count from when they were written', async () => {
        const stop = await house('2026-12-28 20:00');
        stop();
        await setException('guests', 'until', '21:00');
        await setException('guests', 'mode', 1);
        await io.advanceTo('2026-12-28 20:30');
        const stopAgain = await io.start('house-states');
        assert.equal(exception('guests', 'until'), '2026-12-28 21:00');
        stopAgain();

        await setException('guests', 'until', '21:00');
        await io.advanceTo('2026-12-28 23:00');
        await io.start('house-states');
        assert.equal(exception('guests', 'mode'), 0, 'not until 21:00 of the next day');
    });

    it('need no end of their own, and may get it in any order', async () => {
        await house('2026-12-28 20:00', { exceptionLength: 2 * 3600 });
        await setException('night', 'mode', '1');
        assert.equal(active('night'), true);
        assert.equal(exception('night', 'mode'), 1);
        assert.equal(exception('night', 'until'), '2026-12-28 22:00');
        await setException('night', 'until', '2026-12-28 20:30');
        await io.advanceTo('2026-12-28 20:30');
        assert.equal(active('night'), false);
        assert.equal(why('night'), 'time of day (22:00–06:00)');
    });

    it('can say off as well, and can be taken back', async () => {
        await house('2026-12-28 23:00');
        await setException('night', 'mode', 2);
        assert.equal(active('night'), false);
        await setException('night', 'mode', 0);
        assert.equal(active('night'), true);
        assert.equal(exception('night', 'until'), '');
    });

    it('make a state known whose source is unknown', async () => {
        await house('2026-12-28 12:00');
        assert.equal(active('presence'), null);
        await setException('presence', 'mode', 2);
        assert.equal(active('presence'), false);
    });

    it('refuse an end or a mode that makes no sense, and keep what was valid', async () => {
        await house('2026-12-28 20:00');
        await setException('guests', 'until', '22:00');
        await setException('guests', 'mode', 1);
        for (const wrong of ['25:00', 'tomorrow', '2026-12-01 10:00', '2027-02-31 10:00', '', null]) {
            await setException('guests', 'until', wrong);
            assert.equal(exception('guests', 'until'), '2026-12-28 22:00', `${wrong}`);
        }
        await setException('guests', 'mode', 7);
        assert.equal(exception('guests', 'mode'), 1);
        assert.equal(problems().length, 7);
    });

    it('may last longer than a timer can', async () => {
        await house('2026-12-28 20:00');
        await setException('vacation', 'until', '2027-03-28 10:00');
        await setException('vacation', 'mode', 1);
        await io.advance(HOUR);
        assert.equal(active('vacation'), true);
        assert.equal(exception('vacation', 'until'), '2027-03-28 10:00');
    });
});

describe('house-states: good behaviour', () => {
    it('never writes to a source, and writes nothing while nothing changes', async () => {
        await house('2026-12-28 12:00', { presence: 'a.0.home' }, { 'a.0.home': true });
        io.writes.length = 0;
        await io.advance(HOUR);
        assert.deepEqual(io.writes, []);
        await setException('presence', 'mode', 2);
        assert.ok(io.writes.every(({ id }) => id.startsWith(`${BASE}.`)));
        assert.equal(io.get('a.0.home'), true);
    });

    it('keeps the values of states that exist', async () => {
        const stop = await house('2026-12-28 12:00');
        await io.set(`${BASE}.guests.switch`, true, user);
        stop();
        await io.start('house-states');
        assert.equal(active('guests'), true);
    });

    it('does not start with a folder elsewhere or with a source of its own', async () => {
        await house('2026-12-28 12:00', { base: 'hue.0.states' });
        assert.equal(io.states.size, 0);
        await io.start('house-states', { night: `${BASE}.night.active` });
        assert.equal(io.states.size, 0);
        assert.equal(problems().length, 2);
    });

    it('explains everything in one table, in the language of the system', async () => {
        io = new FakeIoBroker('2026-12-28 20:00');
        io.objects.set('system.config', { common: { language: 'de' } });
        await io.start('house-states', {});
        await setException('guests', 'reason', '<b>Oma & Opa</b>');
        await setException('guests', 'until', '22:30');
        await setException('guests', 'mode', 1);
        const table = io.get(`${BASE}.overview`);
        assert.match(table, /<td>Gäste<\/td><td>an<\/td><td>Ausnahme bis 2026-12-28 22:30 \(noch 2:30 h\)/);
        assert.match(table, /&lt;b&gt;Oma &amp; Opa&lt;\/b&gt;/);
        assert.match(table, /<td>Anwesenheit<\/td><td>unbekannt<\/td>/);
    });
});

describe('the rules', () => {
    const night = `${BASE}.night.active`;
    const dimmer = (id, states = { SET: `${id}.level` }) => ({ id, name: id, type: 'dimmer', states });
    const motion = { id: 'm.0.hall', name: 'hall', type: 'motion', states: { ACTUAL: 'm.0.hall.motion' } };
    const lights = [dimmer('l.0.a'), dimmer('l.0.b', { SET: 'l.0.b.level', ON_SET: 'l.0.b.on' })];

    it('light: night starts at 22:00, movement at 22:05 switches on only the dimmed light', async () => {
        await house('2026-12-28 21:50', {}, { 'm.0.hall.motion': false, 'l.0.a.level': 0, 'l.0.b.level': 0, 'l.0.b.on': false });
        await io.start('light-on-motion-at-night', { motion, lights, night });

        await io.set('m.0.hall.motion', true);
        assert.deepEqual([io.get('l.0.a.level'), io.get('l.0.b.level'), io.get('l.0.b.on')], [100, 100, true]);
        await io.set('m.0.hall.motion', false);
        await io.advance(119_000);
        assert.equal(io.get('l.0.a.level'), 100);
        await io.advance(1000);
        assert.deepEqual([io.get('l.0.a.level'), io.get('l.0.b.on')], [0, false]);

        await io.advanceTo('2026-12-28 22:05');
        await io.set('m.0.hall.motion', true);
        assert.deepEqual([io.get('l.0.a.level'), io.get('l.0.b.level'), io.get('l.0.b.on')], [10, 10, true]);
        // new motion within the delay keeps the light on
        await io.set('m.0.hall.motion', false);
        await io.advance(60_000);
        await io.set('m.0.hall.motion', true);
        await io.advance(600_000);
        assert.equal(io.get('l.0.a.level'), 10);
    });

    it('light: a lamp that was already on stays as it is', async () => {
        await house('2026-12-28 23:00', {}, { 'm.0.hall.motion': false, 'l.0.a.level': 70, 'l.0.b.level': 0, 'l.0.b.on': false });
        await io.start('light-on-motion-at-night', { motion, lights, night });
        await io.set('m.0.hall.motion', true);
        assert.deepEqual([io.get('l.0.a.level'), io.get('l.0.b.level')], [70, 10]);
        await io.set('m.0.hall.motion', false);
        await io.advance(120_000);
        assert.deepEqual([io.get('l.0.a.level'), io.get('l.0.b.on')], [70, false]);
    });

    for (const [ifUnknown, level] of [['night', 10], ['day', 100], ['nothing', 0]]) {
        it(`light: an unknown night means "${ifUnknown}" if the user says so`, async () => {
            io = new FakeIoBroker('2026-12-28 12:00');
            await io.set('m.0.hall.motion', false);
            await io.set('l.0.a.level', 0);
            await io.set(night, null);
            await io.start('light-on-motion-at-night', { motion, lights: [dimmer('l.0.a')], night, ifUnknown });
            await io.set('m.0.hall.motion', true);
            assert.equal(io.get('l.0.a.level'), level);
        });
    }

    it('value: follows the state, and leaves the value alone in between and if it is unknown', async () => {
        io = new FakeIoBroker('2026-12-28 12:00');
        await io.set('s.0.volume', 25);
        await io.set(night, false);
        await io.start('value-by-state', { condition: night, target: 's.0.volume' });
        assert.equal(io.get('s.0.volume'), 40);
        await io.set('s.0.volume', 55, user);
        await io.set(night, false);
        assert.equal(io.get('s.0.volume'), 55);
        await io.set(night, null);
        assert.equal(io.get('s.0.volume'), 55);
        await io.set(night, true);
        assert.equal(io.get('s.0.volume'), 10);
    });

    it('value: treats unknown like on or off if the user says so', async () => {
        io = new FakeIoBroker('2026-12-28 12:00');
        await io.set('s.0.volume', 25);
        await io.set(night, null);
        await io.start('value-by-state', { condition: night, target: 's.0.volume', ifUnknown: 'on' });
        assert.equal(io.get('s.0.volume'), 10);
    });

    it('view: switches vis-2 at the change only', async () => {
        io = new FakeIoBroker('2026-12-28 12:00');
        const command = 'vis-2.0.control.command';
        await io.set(command, '');
        await io.set(night, false);
        await io.start('view-by-state', { condition: night, command });
        assert.equal(io.get(command), '');
        await io.set(night, true);
        assert.deepEqual(JSON.parse(io.get(command)), { instance: '*', command: 'changeView', data: 'main/Night' });
        io.writes.length = 0;
        await io.set(night, null);
        await io.set(night, true);
        assert.ok(!io.writes.some(({ id }) => id === command), 'a short unknown opens nothing again');
        await io.set(night, false);
        assert.equal(JSON.parse(io.get(command)).data, 'main/Home');
    });
});
