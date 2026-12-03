'use strict';
// network/uplink_adapter.js against a fake mgu-uplink (ctl.sock + status/lease
// files in a temporary folder). See docs/UPLINK.md.
const assert = require('assert'), fs = require('fs'), path = require('path'), net = require('net');
const { describe, it } = require('./run');
const { mkdtemp, rmrf } = require('./lib/runtime_tmp');
const Adapter = require('../network/uplink_adapter');

function fixture(state, lease) {
    const dir = mkdtemp('lu-'), base = path.join(dir, 'network');
    fs.mkdirSync(base);
    const statusFile = path.join(dir, 'status.json'), leaseFile = path.join(dir, 'lease.json');
    if (state !== undefined) fs.writeFileSync(statusFile, JSON.stringify(state));
    if (lease !== undefined) fs.writeFileSync(leaseFile, JSON.stringify(lease));
    return { dir, base, statusFile, leaseFile };
}
function adapter(f, extra) {
    return new Adapter(f.base, Object.assign({ watch: false, statusFile: f.statusFile, leaseFile: f.leaseFile, group: process.getgid(), resolverGroup: process.getgid(), uplinkVersion: '0.7.20', wait: () => Promise.resolve() }, extra || {}));
}
function recorder(reply) {
    const calls = [];
    const fn = m => { calls.push(JSON.parse(JSON.stringify(m))); return Promise.resolve(typeof reply === 'function' ? reply(m) : reply || { ok: true }); };
    fn.calls = calls;
    return fn;
}
function rejects(promise, re) {
    return promise.then(() => { throw new Error('expected rejection ' + re); }, e => { assert.ok(re.test(e.message), e.message + ' !~ ' + re); return e; });
}
function fakeUplink(handler) {
    const dir = mkdtemp('lc-'), socket = path.join(dir, 'ctl.sock'), seen = [];
    const server = net.createServer(s => {
        let data = '';
        s.on('data', b => { data += b; if (data.indexOf('\n') >= 0) { seen.push(data); handler(s, JSON.parse(data)); } });
        s.on('error', () => {});
    });
    return new Promise(r => server.listen(socket, () => r({ socket, seen, close: () => new Promise(c => server.close(() => { rmrf(dir); c(); })) })));
}

describe('uplink_adapter: ctl.sock transport', () => {
    it('sends one JSON line, resolves {ok:true} and nulls the psk reference', async () => {
        const up = await fakeUplink((s) => s.end('{"ok":true}\n'));
        const message = { op: 'wifi-connect', ssid: 'Hotspot', psk: 'fixture-pass' };
        try {
            assert.strictEqual((await Adapter.request(up.socket, message)).ok, true);
            assert.strictEqual(message.psk, null);
            assert.deepStrictEqual(JSON.parse(up.seen[0]), { op: 'wifi-connect', ssid: 'Hotspot', psk: 'fixture-pass' });
            assert.ok(/\n$/.test(up.seen[0]));
        } finally { await up.close(); }
    });
    it('turns {ok:false} into the uplink error text (control characters removed)', async () => {
        const up = await fakeUplink(s => s.end('{"ok":false,"error":"unknown op \\"wifi-forget\\"\\nx"}\n'));
        try { await rejects(Adapter.request(up.socket, { op: 'wifi-forget', ssid: 'a' }), /^unknown op "wifi-forget" x$/); } finally { await up.close(); }
    });
    it('rejects oversized and incomplete replies and a missing socket', async () => {
        const big = await fakeUplink(s => s.end('{"ok":true,"x":"' + 'a'.repeat(9000) + '"}\n'));
        try { await rejects(Adapter.request(big.socket, { op: 'wifi-scan' }), /Bad uplink reply/); } finally { await big.close(); }
        const cut = await fakeUplink(s => s.end('{"ok":tr'));
        try { await rejects(Adapter.request(cut.socket, { op: 'wifi-scan' }), /Incomplete uplink reply/); } finally { await cut.close(); }
        await rejects(Adapter.request('/nonexistent/mgu-lampa-test.sock', { op: 'wifi-scan', psk: 'x' }), /Uplink not started/);
    });
    it('times out after 3.5 s when the uplink does not answer', async function () {
        this.timeout(8000);
        const up = await fakeUplink(() => {});
        const message = { op: 'wifi-connect', ssid: 'a', psk: 'secret-pass' };
        try { await rejects(Adapter.request(up.socket, message), /Uplink not answering/); assert.strictEqual(message.psk, null); } finally { await up.close(); }
    });
});

describe('uplink_adapter: status', () => {
    it('maps upstream fields and adds link, uplink, signal, ip and savedList', () => {
        const f = fixture({ state: 'online', wifi: { ssid: 'Hotspot', saved: ['Hotspot', 'Home', 'bad\u0007'], link: 'online', signal: -51, networks: [] } }, { ip: '192.0.2.4', dns: ['192.0.2.1'] });
        const a = adapter(f);
        try {
            assert.deepStrictEqual(a.status(), {
                supported: true, shared: true, ssid: 'Hotspot', saved: true, joining: false, connected: true, error: '',
                link: 'online', uplink: 'online', signal: -51, ip: '192.0.2.4', savedList: ['Hotspot', 'Home']
            });
        } finally { a.close(); rmrf(f.dir); }
    });
    it('falls back to the current network signal, the wifi ip, and handles a missing uplink', () => {
        const f = fixture({ state: 'searching', wifi: { link: 'connecting', ip: '10.0.0.9', saved: ['Cafe'], networks: [{ ssid: 'Cafe', signal: -200, current: true }] } });
        const a = adapter(f);
        try {
            const s = a.status();
            assert.strictEqual(s.ssid, 'Cafe'); assert.strictEqual(s.joining, true); assert.strictEqual(s.connected, false);
            assert.strictEqual(s.signal, -127); assert.strictEqual(s.ip, '10.0.0.9'); assert.strictEqual(s.uplink, 'searching');
            fs.unlinkSync(f.statusFile);
            const d = a.status();
            assert.strictEqual(d.uplink, 'down'); assert.strictEqual(d.connected, false); assert.strictEqual(d.signal, null); assert.strictEqual(d.ip, null);
            assert.ok(/Uplink not started/.test(d.error));
        } finally { a.close(); rmrf(f.dir); }
    });
    it('rejects a status file that is a symlink (O_NOFOLLOW)', () => {
        const f = fixture({ state: 'online', wifi: { ssid: 'Real' } });
        const link = path.join(f.dir, 'link.json'); fs.symlinkSync(f.statusFile, link);
        const a = new Adapter(f.base, { watch: false, statusFile: link, leaseFile: f.leaseFile, group: process.getgid(), uplinkVersion: '0.7.20' });
        try { assert.strictEqual(a.status().ssid, ''); assert.strictEqual(a.status().uplink, 'down'); } finally { a.close(); rmrf(f.dir); }
    });
    it('requires an explicit network-status group', () => {
        assert.throws(() => new Adapter('/nonexistent', { watch: false }), /group required/);
    });
});

describe('uplink_adapter: networks sanitising', () => {
    it('keeps at most 32 valid networks, clamps signal and drops extra fields', () => {
        const list = [{ ssid: 'A', signal: 12, secure: 1, psk: 'must-not-return' }, { ssid: 'bad\nname' }, { ssid: 'x'.repeat(33) }, { ssid: '' }, { ssid: 7 }, null, { ssid: 'Ж'.repeat(16), signal: -300 }];
        for (let i = 0; i < 40; i++) list.push({ ssid: 'n' + i, signal: -60 });
        const out = Adapter.networks({ wifi: { networks: list } });
        assert.strictEqual(out.length, 32);
        assert.deepStrictEqual(out[0], { ssid: 'A', signal: 0, secure: true, saved: false, current: false, frequency: 0 });
        assert.deepStrictEqual(out[1].ssid, 'Ж'.repeat(16)); assert.strictEqual(out[1].signal, -127);
        assert.ok(JSON.stringify(out).indexOf('must-not-return') < 0);
        assert.deepStrictEqual(Adapter.networks({}), []);
        assert.deepStrictEqual(Adapter.networks({ wifi: { networks: 'x' } }), []);
    });
});

describe('uplink_adapter: operations', () => {
    it('connect: wifi-enable{on:true} then wifi-connect with psk; nothing persisted; no secret in status', async () => {
        const f = fixture({ state: 'online', wifi: { ssid: 'Hotspot', saved: ['Hotspot'], link: 'connecting' } });
        const send = recorder(), a = adapter(f, { request: send });
        try {
            const r = await a.connect('Hotspot', 'fixture-password');
            assert.strictEqual(r.joining, true);
            assert.deepStrictEqual(send.calls, [{ op: 'wifi-enable', on: true }, { op: 'wifi-connect', ssid: 'Hotspot', psk: 'fixture-password' }]);
            assert.deepStrictEqual(fs.readdirSync(f.base), []);
            assert.ok(JSON.stringify(a.status()).indexOf('fixture-password') < 0);
        } finally { a.close(); rmrf(f.dir); }
    });
    it('connect: an open network (null or empty password) is joined without a psk field', async () => {
        const f = fixture({ state: 'down', wifi: {} });
        const send = recorder(), a = adapter(f, { request: send });
        try {
            await a.connect('Cafe Free', null); await a.connect('Cafe Free', '');
            assert.deepStrictEqual(send.calls.filter(c => c.op === 'wifi-connect'), [{ op: 'wifi-connect', ssid: 'Cafe Free' }, { op: 'wifi-connect', ssid: 'Cafe Free' }]);
        } finally { a.close(); rmrf(f.dir); }
    });
    it('connect: validates SSID and password before any uplink request', async () => {
        const f = fixture({ state: 'down', wifi: {} });
        const send = recorder(), a = adapter(f, { request: send });
        try {
            assert.throws(() => a.connect('x'.repeat(33), 'password1'), /Invalid network name/);
            assert.throws(() => a.connect('', 'password1'), /Invalid network name/);
            assert.throws(() => a.connect('Hot\nspot', 'password1'), /Invalid network name/);
            assert.throws(() => a.connect('Hotspot', 'short'), /8 to 63/);
            assert.throws(() => a.connect('Hotspot', 'x'.repeat(64)), /8 to 63/);
            assert.throws(() => a.connect('Hotspot', 'пароль123'), /8 to 63/);
            assert.throws(() => a.connect('Hotspot', 12345678), /8 to 63/);
            assert.strictEqual(send.calls.length, 0);
        } finally { a.close(); rmrf(f.dir); }
    });
    it('reconnect uses the current/saved SSID without psk and fails without one', async () => {
        const f = fixture({ state: 'down', wifi: { saved: ['Home'] } });
        const send = recorder(), a = adapter(f, { request: send });
        try {
            await a.reconnect();
            assert.deepStrictEqual(send.calls[1], { op: 'wifi-connect', ssid: 'Home' });
            fs.writeFileSync(f.statusFile, JSON.stringify({ state: 'down', wifi: {} }));
            await rejects(a.reconnect(), /No saved network/);
        } finally { a.close(); rmrf(f.dir); }
    });
    it('scan: enable, scan, wait 8.5 s, then read sanitised networks', async () => {
        const f = fixture({ state: 'down', wifi: { networks: [{ ssid: 'A', signal: -40, secure: true, saved: true }] } });
        const waits = [], send = recorder(), a = adapter(f, { request: send, wait: ms => { waits.push(ms); return Promise.resolve(); } });
        try {
            const r = await a.scan();
            assert.deepStrictEqual(send.calls.map(c => c.op), ['wifi-enable', 'wifi-scan']);
            assert.deepStrictEqual(waits, [8500]);
            assert.deepStrictEqual(r, { supported: true, shared: true, networks: [{ ssid: 'A', signal: -40, secure: true, saved: true, current: false, frequency: 0 }] });
        } finally { a.close(); rmrf(f.dir); }
    });
    it('serializes uplink operations: a second scan starts after the first finished', async () => {
        const f = fixture({ state: 'down', wifi: {} });
        const log = [];
        let release;
        const gate = new Promise(r => { release = r; });
        const a = adapter(f, { request: m => { log.push(m.op); return Promise.resolve({ ok: true }); }, wait: () => { log.push('wait'); return log.filter(x => x === 'wait').length === 1 ? gate : Promise.resolve(); } });
        try {
            const one = a.scan(), two = a.scan();
            await new Promise(r => setTimeout(r, 20));
            assert.deepStrictEqual(log, ['wifi-enable', 'wifi-scan', 'wait']);
            release();
            await one; await two;
            assert.deepStrictEqual(log, ['wifi-enable', 'wifi-scan', 'wait', 'wifi-enable', 'wifi-scan', 'wait']);
        } finally { a.close(); rmrf(f.dir); }
    });
    it('a failed operation does not block the next one', async () => {
        const f = fixture({ state: 'down', wifi: {} });
        let n = 0;
        const a = adapter(f, { request: () => (++n === 1 ? Promise.reject(new Error('Wi-Fi is starting')) : Promise.resolve({ ok: true })) });
        try { await rejects(a.scan(), /Wi-Fi is starting/); const r = await a.scan(); assert.strictEqual(r.supported, true); } finally { a.close(); rmrf(f.dir); }
    });
});

describe('uplink_adapter: forget capability', () => {
    it('sends wifi-forget{ssid} when supported (uplink >= 0.7.0)', async () => {
        const f = fixture({ state: 'online', wifi: { saved: [] } });
        const send = recorder(), a = adapter(f, { request: send, uplinkVersion: '0.7.3' });
        try {
            assert.deepStrictEqual(a.capabilities(), { forget: true, openNetworks: true, uplinkVersion: '0.7.3' });
            const r = await a.forget('Home');
            assert.deepStrictEqual(send.calls, [{ op: 'wifi-forget', ssid: 'Home' }]);
            assert.strictEqual(r.supported, true);
        } finally { a.close(); rmrf(f.dir); }
    });
    it('is off for uplink < 0.7.0 and never sends the op', async () => {
        const f = fixture({ state: 'online', wifi: {} });
        const send = recorder(), a = adapter(f, { request: send, uplinkVersion: '0.6.0' });
        try {
            assert.strictEqual(a.capabilities().forget, false);
            await rejects(a.forget('Home'), /not supported/);
            assert.strictEqual(send.calls.length, 0);
        } finally { a.close(); rmrf(f.dir); }
    });
    it('unknown version: on, and an "unknown op" reply switches it off', async () => {
        const f = fixture({ state: 'online', wifi: {} });
        const send = recorder(), a = adapter(f, { uplinkVersion: null, request: m => { send(m); return Promise.reject(new Error('unknown op "wifi-forget"')); } });
        try {
            assert.deepStrictEqual(a.capabilities(), { forget: true, openNetworks: true, uplinkVersion: null });
            await rejects(a.forget('Home'), /not supported/);
            assert.strictEqual(a.capabilities().forget, false);
            await rejects(a.forget('Home'), /not supported/);
            assert.strictEqual(send.calls.length, 1);
        } finally { a.close(); rmrf(f.dir); }
    });
    it('other forget errors pass through and keep the capability', async () => {
        const f = fixture({ state: 'online', wifi: {} });
        const a = adapter(f, { request: () => Promise.reject(new Error('Wi-Fi is starting')) });
        try { await rejects(a.forget('Home'), /Wi-Fi is starting/); assert.strictEqual(a.capabilities().forget, true); assert.throws(() => a.forget('bad\u0000'), /Invalid network name/); } finally { a.close(); rmrf(f.dir); }
    });
    it('reads the installed version from the mgu-deploy current link', () => {
        const dir = mkdtemp('lv-');
        try {
            fs.mkdirSync(path.join(dir, 'versions')); fs.mkdirSync(path.join(dir, 'versions', '0.7.20'));
            fs.symlinkSync(path.join(dir, 'versions', '0.7.20'), path.join(dir, 'current'));
            assert.strictEqual(Adapter.installedUplinkVersion(path.join(dir, 'current')), '0.7.20');
            assert.strictEqual(Adapter.installedUplinkVersion(path.join(dir, 'missing')), null);
            assert.ok(Adapter.versionAtLeast([0, 7, 3], Adapter.FORGET_SINCE));
            assert.ok(!Adapter.versionAtLeast([0, 6, 99], Adapter.FORGET_SINCE));
            assert.ok(Adapter.versionAtLeast([1, 0, 0], Adapter.FORGET_SINCE));
            assert.strictEqual(Adapter.parseVersion('0.7'), null);
        } finally { rmrf(dir); }
    });
});

describe('uplink_adapter: lease sync', () => {
    it('writes resolv.conf in place (same inode) only from validated lease DNS', () => {
        const f = fixture({ state: 'online', wifi: { ssid: 'Hotspot', link: 'online' } }, { ip: '192.0.2.4', dns: ['192.0.2.1', '2001:db8::1'], updated: 'one' });
        const resolverFile = path.join(f.base, 'resolv.conf'); fs.writeFileSync(resolverFile, 'old');
        const a = adapter(f);
        try {
            const inode = fs.statSync(resolverFile).ino;
            a.syncLease();
            assert.strictEqual(a.error, '');
            assert.strictEqual(fs.statSync(resolverFile).ino, inode);
            assert.strictEqual(fs.readFileSync(resolverFile, 'utf8'), 'nameserver 192.0.2.1\nnameserver 2001:db8::1\noptions timeout:2 attempts:2\n');
            const status = JSON.parse(fs.readFileSync(path.join(f.dir, 'network-status.json'), 'utf8'));
            assert.strictEqual(status.connected, true); assert.strictEqual(status.shared, true);
            assert.deepStrictEqual(Object.keys(status).sort(), ['connected', 'shared', 'updated']);
            assert.strictEqual(fs.statSync(path.join(f.dir, 'network-status.json')).mode & 0o777, 0o640);
            fs.writeFileSync(f.leaseFile, JSON.stringify({ ip: '192.0.2.4', dns: ['192.0.2.1\nsearch evil'], updated: 'two' }));
            a.syncLease();
            assert.strictEqual(fs.readFileSync(resolverFile, 'utf8').indexOf('evil'), -1);
            assert.strictEqual(JSON.parse(fs.readFileSync(path.join(f.dir, 'network-status.json'), 'utf8')).connected, false);
            assert.strictEqual(fs.statSync(resolverFile).ino, inode);
        } finally { a.close(); rmrf(f.dir); }
    });
    it('refuses a symlinked output instead of writing through it', () => {
        const f = fixture({ state: 'online' }, { ip: '192.0.2.4', dns: ['192.0.2.1'] });
        const target = path.join(f.dir, 'unrelated'); fs.writeFileSync(target, 'untouched');
        fs.symlinkSync(target, path.join(f.base, 'resolv.conf'));
        const a = adapter(f);
        try { a.syncLease(); assert.ok(/DNS/.test(a.error)); assert.strictEqual(fs.readFileSync(target, 'utf8'), 'untouched'); } finally { a.close(); rmrf(f.dir); }
    });
    it('resolver() accepts only IP literals', () => {
        assert.strictEqual(Adapter.resolver(null), null);
        assert.strictEqual(Adapter.resolver({ ip: 'x', dns: ['1.1.1.1'] }), null);
        assert.strictEqual(Adapter.resolver({ ip: '10.0.0.2', dns: [] }), null);
        assert.strictEqual(Adapter.resolver({ ip: '10.0.0.2', dns: ['1.1.1.1', '2.2.2.2', '3.3.3.3', '4.4.4.4'] }).split('nameserver').length - 1, 3);
    });
});
