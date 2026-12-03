'use strict';
const { describe, it, assert } = require('./run');
const Parked = require('../src/frontend/parked');

function clock() { let t = 1000; const now = () => t; now.add = ms => { t += ms; }; return now; }
const raw = kmh => ({ speedVehicleCentreOfGravity: Math.round(kmh * 64) });

describe('parked', () => {
    it('scales the raw value by 1/64 km/h', () => {
        const now = clock(), p = new Parked({ now });
        assert.ok(p.feed({ speedVehicleCentreOfGravity: 640 }));
        assert.strictEqual(p.state().speed, 10);
        p.feed({ speedVehicleCentreOfGravity: 100 });
        assert.strictEqual(p.state().speed, 1.6);
    });
    it('65535 and garbage are invalid', () => {
        const now = clock(), p = new Parked({ now });
        assert.strictEqual(p.feed({ speedVehicleCentreOfGravity: 65535 }), false);
        assert.strictEqual(p.feed({}), false);
        assert.strictEqual(p.feed(null), false);
        assert.strictEqual(p.feed({ speedVehicleCentreOfGravity: -5 }), false);
        assert.strictEqual(p.feed({ speedVehicleCentreOfGravity: NaN }), false);
        assert.strictEqual(p.state().known, false);
        assert.strictEqual(p.feed({ speedVehicleCentreOfGravity: '128' }), true);
        assert.strictEqual(p.state().speed, 2);
    });
    it('threshold 3 km/h', () => {
        const now = clock(), p = new Parked({ now });
        p.feed(raw(2.9));
        assert.deepStrictEqual([p.state().known, p.state().moving], [true, false]);
        p.feed(raw(3));
        assert.deepStrictEqual([p.state().known, p.state().moving], [true, true]);
        p.feed(raw(0));
        assert.strictEqual(p.state().moving, false);
    });
    it('a sample older than 5 s makes the speed unknown', () => {
        const now = clock(), p = new Parked({ now });
        p.feed(raw(50));
        now.add(5000);
        assert.deepStrictEqual(p.state(), { known: true, moving: true, speed: 50, grace: false });
        now.add(1);
        assert.deepStrictEqual(p.state(), { known: false, moving: false, speed: null, grace: false });
        p.feed({ speedVehicleCentreOfGravity: 65535 });         // invalid does not refresh
        assert.strictEqual(p.state().known, false);
        p.feed(raw(0));
        assert.deepStrictEqual(p.state(), { known: true, moving: false, speed: 0, grace: false });
    });
    it('grace while the first 5 s pass without any sample', () => {
        const now = clock(), p = new Parked({ now });
        assert.strictEqual(p.state().grace, true);
        now.add(4999);
        assert.strictEqual(p.state().grace, true);
        now.add(1);
        assert.deepStrictEqual(p.state(), { known: false, moving: false, speed: null, grace: false });
    });
    it('watch() subscribes Vehicle2.statusCarSpeed2 through ctx.signals', async () => {
        let handlers = null, args = null;
        const logs = [];
        const ctx = { signals: { watch: (iface, ver, h, log, opts) => { handlers = h; args = [iface, ver, opts]; return Promise.resolve({ available: true }); } } };
        const p = Parked.watch(ctx, { info: m => logs.push(m), error: m => logs.push(m) });
        assert.deepStrictEqual(args, ['de.bmw.infotainment.vehicle.Vehicle2', '1', { pollMs: 2000 }]);
        handlers.statusCarSpeed2(raw(20));
        assert.strictEqual(p.state().moving, true);
        await new Promise(r => setImmediate(r));
        assert.ok(/subscribed/.test(logs[0]));
        assert.ok(Parked.watch({}, null) instanceof Parked);   // no signals: still usable
        const failing = Parked.watch({ signals: { watch: () => { throw new Error('x'); } } }, { error: m => logs.push(m) });
        assert.strictEqual(failing.state().known, false);
    });
});
