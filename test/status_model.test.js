'use strict';
const { describe, it, assert } = require('./run');
const fs = require('fs'), path = require('path');
const { evaluate } = require('../src/frontend/status_model');
const LOCALE = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'frontend', 'locale_keys_models.json'), 'utf8'));

const RUNNING = { state: 'running' };
const ONLINE = { connected: true, uplink: 'online', ssid: 'Home' };
const OFFLINE = { connected: false, uplink: 'searching', ssid: '' };
const MOVING = { known: true, moving: true };
const base = extra => Object.assign({ svc: RUNNING, conn: true, wifi: ONLINE, probe: null, lampa: { ready: true }, mode: 'lampa', driveMode: 'pause', parked: { known: true, moving: false }, media: { playing: false } }, extra || {});
const ids = r => r.overlay ? r.overlay.actions.map(a => a.id) : [];

describe('status_model rows', () => {
    it('1: service missing', () => {
        const r = evaluate(base({ svc: null, conn: false }));
        assert.deepStrictEqual([r.row, r.severity, r.overlay.kind, r.primary, r.chip.tone], [1, 'crit', 'service-missing', 'close', 'crit']);
        assert.strictEqual(r.overlay.title, 'status.serviceMissing');
        assert.strictEqual(evaluate(base({ svc: { state: 'missing' }, conn: false })).row, 1);
    });
    it('2: waiting for the app uid', () => {
        const r = evaluate(base({ svc: { state: 'waiting_for_app' }, conn: false }));
        assert.deepStrictEqual([r.row, r.overlay.kind, ids(r)], [2, 'waiting-app', ['close']]);
    });
    it('3: service failed (engine missing variant, error passed as args)', () => {
        for (const s of ['setup_failed', 'backend_launch_failed', 'backend_exited']) {
            const r = evaluate(base({ svc: { state: s, error: 'boom\nline' }, conn: false }));
            assert.deepStrictEqual([r.row, r.primary, ids(r)], [3, 'retry', ['retry', 'close']], s);
            assert.strictEqual(r.overlay.detail, 'status.failedDetail');
            assert.strictEqual(r.overlay.args.error, 'boom line');
        }
        assert.strictEqual(evaluate(base({ svc: { state: 'setup_failed', error: 'engine not found' } })).overlay.detail, 'status.engineMissing');
        assert.strictEqual(evaluate(base({ svc: { state: 'setup_failed' } })).overlay.detail, 'status.failedDetail');
    });
    it('shown texts never carry a raw {error} (backend texts are German/English)', () => {
        const LOC = LOCALE;
        for (const input of [{ svc: { state: 'backend_exited', error: 'backend exited with code 1' }, conn: false },
            { probe: { https: false, error: 'getaddrinfo EAI_AGAIN lampa.mx' }, mode: 'lampa' }, { fault: 'Chromium crashed (SIGSEGV)', mode: 'lampa' }]) {
            const o = evaluate(base(input)).overlay;
            for (const k of [o.title, o.detail]) for (const lang of ['ru', 'en', 'de']) assert.ok(!/\{error\}/.test(LOC[k][lang]), k + ' ' + lang);
        }
    });
    it('4: starting or not connected', () => {
        for (const extra of [{ svc: { state: 'preparing' } }, { svc: { state: 'starting' } }, { conn: false }]) {
            const r = evaluate(base(extra));
            assert.deepStrictEqual([r.row, r.severity, r.overlay.kind, r.overlay.spinner, r.primary, r.chip.text], [4, 'warn', 'starting', true, null, 'chip.starting']);
        }
    });
    it('5: no uplink: overlay in lampa mode, chip + banner in the shell', () => {
        const r = evaluate(base({ wifi: OFFLINE }));
        assert.deepStrictEqual([r.row, r.overlay.kind, r.primary, r.chip.text, r.chip.tone], [5, 'offline', 'wifi', 'chip.offline', 'crit']);
        const h = evaluate(base({ wifi: OFFLINE, mode: 'home' }));
        assert.deepStrictEqual([h.row, h.overlay, h.banner, h.primary], [5, null, 'status.offline', 'wifi']);
        assert.strictEqual(evaluate(base({ wifi: { connected: false } })).row, 5);    // no uplink field: connected decides
    });
    it('without Wi-Fi control (supported:false) the network probe decides, not connected:null', () => {
        const NOCTL = { supported: false, mode: 'laptop', connected: null };
        const ok = evaluate(base({ wifi: NOCTL, probe: { https: true, dns: true } }));
        assert.deepStrictEqual([ok.row, ok.overlay, ok.chip.text, ok.chip.tone], [0, null, 'chip.online', 'ok']);
        const unknown = evaluate(base({ wifi: NOCTL, probe: null }));
        assert.deepStrictEqual([unknown.row, unknown.overlay, unknown.chip.text], [0, null, 'chip.checking']);
        const down = evaluate(base({ wifi: NOCTL, probe: { https: false, error: 'x' } }));
        assert.deepStrictEqual([down.row, down.overlay.kind], [5, 'offline']);
        // a broker error in the frontend ({supported:false, error}) is no proof of being offline either
        assert.strictEqual(evaluate(base({ wifi: { supported: false, error: 'Wi-Fi service is not installed or not running' }, probe: { https: true } })).row, 0);
    });
    it('6: online but DNS/HTTPS fails', () => {
        const r = evaluate(base({ probe: { dns: true, https: false, error: 'tls' } }));
        assert.deepStrictEqual([r.row, r.overlay.kind, ids(r), r.primary, r.overlay.args.error], [6, 'no-https', ['check', 'wifi'], 'check', 'tls']);
    });
    it('7: lampa boot timeout (+ noNetwork variant, mirror switch)', () => {
        const r = evaluate(base({ lampa: { bootTimeout: true } }));
        assert.deepStrictEqual([r.row, r.overlay.title, ids(r), r.primary], [7, 'status.bootTimeout', ['reload', 'mirror', 'wifi'], 'reload']);
        const n = evaluate(base({ lampa: { bootTimeout: true, noNetwork: true }, onMirror: true }));
        assert.deepStrictEqual([n.overlay.title, ids(n)], ['status.bootTimeoutNoNetwork', ['reload', 'mainServer', 'wifi']]);
    });
    it('8: browser fault', () => {
        const r = evaluate(base({ fault: 'renderer crashed' }));
        assert.deepStrictEqual([r.row, r.overlay.kind, r.primary, r.overlay.args.error], [8, 'fault', 'restart', 'renderer crashed']);
    });
    it('9: off-site bar', () => {
        const r = evaluate(base({ lampa: { ready: true, offsite: true } }));
        assert.deepStrictEqual([r.row, r.severity, r.overlay.kind, r.overlay.bar, r.primary], [9, 'info', 'offsite', true, 'return']);
        assert.strictEqual(evaluate(base({ lampa: { ready: true, offsite: true }, mode: 'home' })).row, 0);
    });
    it('10: driving overlay (pause / audio / allow / unknown speed)', () => {
        const r = evaluate(base({ parked: MOVING, media: { playing: true } }));
        assert.deepStrictEqual([r.row, r.overlay.kind, r.overlay.title, r.overlay.detail, r.primary, r.overlay.pause], [10, 'driving', 'drive.title', 'drive.detailPause', 'ok', true]);
        const a = evaluate(base({ parked: MOVING, media: { playing: true }, driveMode: 'audio' }));
        assert.deepStrictEqual([a.row, a.overlay.detail, a.overlay.pause], [10, 'drive.detailAudio', false]);
        // 'pause' after the pause took effect (player still open): still the pause text
        const p = evaluate(base({ parked: MOVING, media: { playing: false, player: true } }));
        assert.deepStrictEqual([p.row, p.overlay.detail, p.overlay.pause], [10, 'drive.detailPause', false]);
        assert.strictEqual(evaluate(base({ parked: MOVING, media: { playing: true }, driveMode: 'allow' })).row, 0);
        assert.strictEqual(evaluate(base({ parked: { known: false }, media: { playing: true } })).row, 10);
        assert.strictEqual(evaluate(base({ parked: MOVING, media: { playing: false } })).row, 0);
        const given = evaluate(base({ drive: { cover: true, pause: false, mute: false, reason: 'moving' } }));
        assert.strictEqual(given.row, 10);
    });
    it('loading and all-good', () => {
        const l = evaluate(base({ lampa: { ready: false } }));
        assert.deepStrictEqual([l.row, l.overlay.kind, l.overlay.spinner], [11, 'loading', true]);
        const ok = evaluate(base({ mode: 'home', lampa: {} }));
        assert.deepStrictEqual([ok.row, ok.severity, ok.overlay, ok.banner, ok.chip], [0, 'ok', null, null, { text: 'chip.wifi', tone: 'ok', args: { ssid: 'Home' } }]);
        const unknown = evaluate(base({ wifi: null, mode: 'home' }));
        assert.deepStrictEqual([unknown.severity, unknown.chip.text], ['info', 'chip.checking']);
    });
});

describe('status_model precedence', () => {
    it('earlier rows win', () => {
        const all = { svc: null, conn: false, wifi: OFFLINE, probe: { https: false }, lampa: { bootTimeout: true, offsite: true }, fault: 'x', parked: MOVING, media: { playing: true } };
        assert.strictEqual(evaluate(base(all)).row, 1);
        assert.strictEqual(evaluate(base(Object.assign({}, all, { svc: { state: 'waiting_for_app' } }))).row, 2);
        assert.strictEqual(evaluate(base(Object.assign({}, all, { svc: { state: 'backend_exited' } }))).row, 3);
        assert.strictEqual(evaluate(base(Object.assign({}, all, { svc: { state: 'starting' }, conn: true }))).row, 4);
        const live = Object.assign({}, all, { svc: RUNNING, conn: true });
        assert.strictEqual(evaluate(base(live)).row, 10);                               // safety cover beats network rows
        live.media = { playing: false };
        assert.strictEqual(evaluate(base(live)).row, 5);
        live.wifi = ONLINE;
        assert.strictEqual(evaluate(base(live)).row, 6);
        live.probe = { https: true };
        assert.strictEqual(evaluate(base(live)).row, 7);
        live.lampa = { ready: true, offsite: true };
        assert.strictEqual(evaluate(base(live)).row, 8);
        live.fault = null;
        assert.strictEqual(evaluate(base(live)).row, 9);
    });
    it('every key it can return exists in locale_keys_models.json with ru/en/de', () => {
        const inputs = [
            { svc: null, conn: false }, { svc: { state: 'waiting_for_app' } }, { svc: { state: 'setup_failed', error: 'e' } },
            { svc: { state: 'setup_failed', error: 'engine' } }, { conn: false }, { wifi: OFFLINE }, { wifi: OFFLINE, mode: 'home' },
            { probe: { https: false, error: 'x' } }, { probe: { https: false }, mode: 'home' }, { lampa: { bootTimeout: true } },
            { lampa: { bootTimeout: true, noNetwork: true }, onMirror: true }, { fault: 'f' }, { fault: 'f', mode: 'home' },
            { lampa: { ready: true, offsite: true } }, { parked: MOVING, media: { playing: true } },
            { parked: MOVING, media: { playing: true }, driveMode: 'audio' }, { lampa: {} }, { mode: 'home' }, { wifi: null },
            { wifi: { connected: true, uplink: 'online' } }
        ];
        const keys = {};
        for (const i of inputs) {
            const r = evaluate(base(i));
            keys[r.chip.text] = 1;
            if (r.banner) keys[r.banner] = 1;
            if (r.overlay) {
                keys[r.overlay.title] = 1;
                if (r.overlay.detail) keys[r.overlay.detail] = 1;
                for (const a of r.overlay.actions) keys[a.label] = 1;
            }
        }
        for (const k of Object.keys(keys)) {
            assert.ok(LOCALE[k], 'missing locale key ' + k);
            for (const l of ['ru', 'en', 'de']) assert.ok(typeof LOCALE[k][l] === 'string' && LOCALE[k][l], k + '.' + l);
        }
        for (const k of Object.keys(LOCALE)) for (const l of ['ru', 'en', 'de']) assert.ok(LOCALE[k][l], k + '.' + l);
    });
});
