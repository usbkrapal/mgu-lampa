'use strict';
const { describe, it, assert } = require('./run');
const W = require('../src/frontend/wifi_model');

function clock() { let t = 0; const now = () => t; now.add = ms => { t += ms; }; return now; }

describe('wifi_model helpers', () => {
    it('bars(dBm)', () => {
        const cases = [[-30, 4], [-55, 4], [-56, 3], [-65, 3], [-66, 2], [-75, 2], [-76, 1], [-85, 1], [-86, 0], [-127, 0], [null, 0], [NaN, 0]];
        for (const c of cases) assert.strictEqual(W.bars(c[0]), c[1], String(c[0]));
    });
    it('validatePsk: 8..63 printable ASCII', () => {
        assert.ok(W.validatePsk('12345678'));
        assert.ok(W.validatePsk('a'.repeat(63)));
        assert.ok(W.validatePsk('pass word ~!'));
        assert.ok(!W.validatePsk('1234567'));
        assert.ok(!W.validatePsk('a'.repeat(64)));
        assert.ok(!W.validatePsk('пароль123'));
        assert.ok(!W.validatePsk('abc\tdefgh'));
        assert.ok(!W.validatePsk(null));
    });
    it('validateSsid: 1..32 UTF-8 bytes, no control characters', () => {
        assert.ok(W.validateSsid('Home'));
        assert.ok(W.validateSsid('x'.repeat(32)));
        assert.ok(W.validateSsid('Дом-сеть'));                 // 15 bytes
        assert.ok(!W.validateSsid('Ж'.repeat(17)));              // 34 bytes
        assert.ok(!W.validateSsid(''));
        assert.ok(!W.validateSsid('a\nb'));
        assert.ok(!W.validateSsid('a\u007fb'));
        assert.ok(!W.validateSsid(42));
    });
    it('sortNetworks: sanitize, dedupe (strongest), current, saved, signal', () => {
        const list = [
            { ssid: 'B', signal: -70, secure: true },
            { ssid: 'A', signal: -40, secure: true },
            { ssid: 'S', signal: -80, secure: true, saved: true },
            { ssid: 'C', signal: -90, secure: false, current: true },
            { ssid: 'B', signal: -50, secure: true, psk: 'leak' },
            { ssid: 'bad\u0001', signal: -10 },
            { ssid: '', signal: -10 },
            { signal: -10 },
            null,
            { ssid: 'Z', signal: 20 }
        ];
        const out = W.sortNetworks(list);
        assert.deepStrictEqual(out.map(n => n.ssid), ['C', 'S', 'Z', 'A', 'B']);
        assert.strictEqual(out[2].signal, 0);                      // clamped
        assert.deepStrictEqual(out[4], { ssid: 'B', signal: -50, secure: true, saved: false, current: false });
        assert.ok(!('psk' in out[4]));
        const withStatus = W.sortNetworks(list, { connected: true, ssid: 'A', savedList: ['B'] });
        assert.deepStrictEqual(withStatus.map(n => n.ssid), ['A', 'C', 'B', 'S', 'Z']);
        const many = [];
        for (let i = 0; i < 40; i++) many.push({ ssid: 'n' + i, signal: -i });
        assert.strictEqual(W.sortNetworks(many).length, 32);
        assert.deepStrictEqual(W.sortNetworks(null), []);
    });
    it('page(), securityKey(), pollInterval(), errorKey()', () => {
        const list = [1, 2, 3, 4, 5, 6, 7, 8];
        assert.deepStrictEqual(W.page(list, 1), { items: [7, 8], page: 1, pages: 2 });
        assert.deepStrictEqual(W.page(list, 9), { items: [7, 8], page: 1, pages: 2 });
        assert.deepStrictEqual(W.page([], 0), { items: [], page: 0, pages: 1 });
        assert.strictEqual(W.securityKey({ secure: true }), 'wifi.secure');
        assert.strictEqual(W.securityKey({ secure: false }), 'wifi.open');
        assert.strictEqual(W.pollInterval(true), 2500);
        assert.strictEqual(W.pollInterval(false), 10000);
        assert.strictEqual(W.errorKey('4-way handshake failed'), 'wifi.err.password');
        assert.strictEqual(W.errorKey(new Error('uplink not started')), 'wifi.err.uplink');
        assert.strictEqual(W.errorKey('network not found'), 'wifi.err.notFound');
        assert.strictEqual(W.errorKey('psk required', { open: true }), 'wifi.err.password');
        assert.strictEqual(W.errorKey('rejected', { open: true }), 'wifi.err.openNeedsStore');
        assert.strictEqual(W.errorKey('whatever'), 'wifi.err.generic');
        assert.strictEqual(W.errorKey(''), 'wifi.err.generic');
    });
});

describe('WifiFlow', () => {
    const NETS = { networks: [{ ssid: 'Home', signal: -50, secure: true }, { ssid: 'Cafe', signal: -60, secure: false }, { ssid: 'Old', signal: -70, secure: true, saved: true }] };

    it('scan -> list', () => {
        const f = new W.WifiFlow({ now: clock() });
        assert.deepStrictEqual(f.scan(), { op: 'wifiScan' });
        assert.strictEqual(f.state, 'scanning');
        assert.strictEqual(f.scan(), null);                        // no double scan
        f.scanDone(NETS);
        assert.strictEqual(f.state, 'list');
        assert.deepStrictEqual(f.networks.map(n => n.ssid), ['Old', 'Home', 'Cafe']);
        f.scan(); f.scanFailed(new Error('uplink not answering'));
        assert.deepStrictEqual([f.state, f.errorKey], ['list', 'wifi.err.uplink']);
    });
    it('secure network: password -> connecting -> connected', () => {
        const f = new W.WifiFlow({ now: clock() });
        f.onStatus({ connected: false, error: 'old error' });
        f.scan(); f.scanDone(NETS);
        assert.strictEqual(f.select(f.networks[1]), null);
        assert.strictEqual(f.state, 'password');
        assert.strictEqual(f.submitPassword('short'), null);
        assert.strictEqual(f.errorKey, 'wifi.err.pskFormat');
        assert.deepStrictEqual(f.submitPassword('correct horse'), { op: 'wifiConnect', ssid: 'Home', password: 'correct horse' });
        assert.strictEqual(f.state, 'connecting');
        f.onStatus({ connected: false, joining: true, error: 'old error' });  // stale error ignored
        assert.strictEqual(f.state, 'connecting');
        f.onStatus({ connected: true, ssid: 'Other' });                       // another network: not yet
        assert.strictEqual(f.state, 'connecting');
        f.onStatus({ connected: true, ssid: 'Home' });
        assert.deepStrictEqual([f.state, f.errorKey], ['connected', null]);
        assert.ok(!JSON.stringify(f.view()).includes('correct horse'));
    });
    it('wrong password -> failed -> list', () => {
        const f = new W.WifiFlow({ now: clock() });
        f.scan(); f.scanDone(NETS);
        f.select(f.networks[1]); f.submitPassword('wrongpass');
        f.onStatus({ connected: false, error: 'WRONG_KEY: authentication failed' });
        assert.deepStrictEqual([f.state, f.errorKey], ['failed', 'wifi.err.password']);
        f.cancel();
        assert.strictEqual(f.state, 'list');
    });
    it('saved and open networks connect without a password', () => {
        const f = new W.WifiFlow({ now: clock() });
        f.scan(); f.scanDone(NETS);
        assert.deepStrictEqual(f.select(f.networks[0]), { op: 'wifiConnect', ssid: 'Old', password: null });
        f.connectFailed(new Error('busy'));
        f.cancel();
        assert.deepStrictEqual(f.select(f.networks[2]), { op: 'wifiConnect', ssid: 'Cafe', password: null });
        f.connectFailed(new Error('psk missing for new network?'));
        assert.deepStrictEqual([f.state, f.errorKey], ['failed', 'wifi.err.password']);
        f.cancel(); f.select(f.networks[2]); f.connectFailed(new Error('rejected'));
        assert.strictEqual(f.errorKey, 'wifi.err.openNeedsStore');
    });
    it('40 s timeout', () => {
        const now = clock(), f = new W.WifiFlow({ now });
        f.scan(); f.scanDone(NETS); f.select(f.networks[0]);
        now.add(39999); f.tick();
        assert.strictEqual(f.state, 'connecting');
        now.add(1); f.tick();
        assert.deepStrictEqual([f.state, f.errorKey], ['failed', 'wifi.err.timeout']);
    });
    it('uplink offline: the connect request fails', () => {
        const f = new W.WifiFlow({ now: clock() });
        f.scan(); f.scanDone(NETS); f.select(f.networks[1]); f.submitPassword('12345678');
        f.connectFailed(new Error('uplink not started'));
        assert.deepStrictEqual([f.state, f.errorKey], ['failed', 'wifi.err.uplink']);
    });
    it('reconnect uses the saved network', () => {
        const f = new W.WifiFlow({ now: clock() });
        f.onStatus({ connected: false, ssid: 'Old', savedList: ['Old'] });
        assert.deepStrictEqual(f.reconnect(), { op: 'wifiReconnect' });
        assert.strictEqual(f.target.ssid, 'Old');
        f.onStatus({ connected: true, ssid: 'Old' });
        assert.strictEqual(f.state, 'connected');
    });
});
