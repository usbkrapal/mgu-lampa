'use strict';
// src/frontend/lampa_app.js (the orchestrator behind apps/lampa/lampa_frontend.js) end to end:
// a fake kit ctx (kit Recorder for the canvas, stubbed ui/display) + the real lampa_client.js
// + dev/fake_backend.js in process. Covers boot -> home, Watch -> Lampa (start, frames,
// resize), knob -> keys on the controller's axis, long press at the root -> home, the drive
// gate (pause / audio / allow), the off-site bar, popups closed, the Wi-Fi password flow,
// settings persistence and the zoom resize. Needs the pinned kit (.kit) for the Recorder.
const fs = require('fs'), os = require('os'), path = require('path');
const assert = require('assert');
const { describe, it, before, after } = require('./run');

const preview = require('../tools/preview_shell');
const fake = require('../dev/fake_backend');
const identity = require('../src/shared/identity.json');

const delay = ms => new Promise(r => setTimeout(r, ms));
function rmrf(target) {
    let st;
    try { st = fs.lstatSync(target); } catch (e) { return; }
    if (st.isDirectory()) { fs.readdirSync(target).forEach(n => rmrf(path.join(target, n))); fs.rmdirSync(target); }
    else fs.unlinkSync(target);
}
async function until(fn, what, ms) {
    const end = Date.now() + (ms || 4000);
    for (;;) {
        const v = fn();
        if (v) return v;
        if (Date.now() > end) throw new Error('timeout: ' + what);
        await delay(20);
    }
}

// FrontCCU samples
function Knob() { this.k = 1000; }
Knob.prototype.s = function (pb, df) { return { frontRotaryEncoderOperation: this.k, frontRotaryEncoderPushButton: pb || 0, frontRotaryEncoderDeflection: df || 0 }; };
Knob.prototype.turn = function (d) { this.k = (this.k + d + 65536) % 65536; return this.s(0, 0); };

function harness(dir, socketPath, opts) {
    opts = opts || {};
    const K = preview.stageKit();
    const LampaClient = require('../src/frontend/lampa_client');
    const visible = { MAIN: true };
    const frames = [];
    const display = { focusKey: null, pageTargets: [], _touch() {}, _repaint() {} };
    const parked = { s: { known: true, moving: false, speed: 0, grace: false }, state() { return this.s; } };
    const ctx = {
        dataDir: dir, spec: { version: '0.1.0' }, display: display, log: { info() {}, warn() {}, error() {} },
        app: { currentVehicleUnits: { getLanguage: () => opts.lang || 'ru_RU' } },
        ui: {
            isVisible: n => !!visible[n], hasFocus: () => true, onVisible() {}, onFocus() {}, onClick() {},
            open: () => Promise.resolve(), close: n => { visible[n] = false; return Promise.resolve(); },
            image: (name, cv) => { display.pageTargets = cv.targets.slice(); frames.push(cv); return Promise.resolve(); }
        },
        controller: { onInput() {} }, hideButton() {},
        canvas: (w, h) => { const r = new K.record.Recorder(w, h, { textScale: 1.2 }); r.extra = 80; return r; }
    };
    class Client extends LampaClient { constructor(o) { super(Object.assign({}, o, { socketPath: socketPath, retryMs: 100 })); } }
    const images = [];
    const app = require('../src/frontend/lampa_app').start(ctx, {
        Client: Client, readStatus: () => ({ state: 'running', version: '0.1.0' }), Parked: { watch: () => parked },
        setImage: (id, w, h) => images.push({ id: id, w: w, h: h }), markDirty() {}
    });
    return { app: app, ctx: ctx, display: display, parked: parked, frames: frames, images: images, visible: visible, knob: new Knob() };
}

const kit = preview.kitAvailable();

(kit ? describe : describe.skip)('lampa_app: the frontend against the fake backend', () => {
    let dir, server, h;
    const press = (long) => {
        const app = h.app, k = h.knob;
        app.input(k.s(1, 0));
        if (long) app.input(k.s(2, 0));
        app.input(k.s(0, 0));
    };
    const step = async (n) => { for (let i = 0; i < (n || 1); i++) { h.app.draw(); await delay(15); } };
    const drawUntil = async (fn, what, ms) => { const end = Date.now() + (ms || 4000); for (;;) { h.app.draw(); const v = fn(); if (v) return v; if (Date.now() > end) throw new Error('timeout: ' + what); await delay(20); } };

    before(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mgla-'));
        server = new fake.FakeBackend({ socketPath: path.join(dir, 'b.sock'), statusPath: path.join(dir, 'status.json'), scanMs: 40, connectMs: 60, bootMs: 40 });
        return server.start().then(() => { h = harness(dir, server.socketPath); });
    });
    after(() => { if (h) h.app.destroy(); return server.close().then(() => rmrf(dir)); });

    it('boots into the home screen (startMode menu) with Watch focused and the Wi-Fi chip', async () => {
        await drawUntil(() => h.app.mode() === 'home', 'home');
        await drawUntil(() => h.app.state().wifi, 'wifi status');
        await step(2);
        const st = h.app.state();
        assert.strictEqual(st.focus, 'home-watch');
        assert.deepStrictEqual(st.targets, ['home-watch', 'home-wifi', 'home-settings', 'home-close']);
        assert.strictEqual(st.status.chip.text, 'chip.wifi');
    });
    it('the knob moves the shell focus ring; a short press opens Watch -> Lampa starts', async () => {
        h.app.input(h.knob.s(0, 0));          // the first sample is the counter's baseline
        h.app.input(h.knob.turn(1)); await step();
        assert.strictEqual(h.app.state().focus, 'home-wifi');
        h.app.input(h.knob.turn(-1)); await step();
        assert.strictEqual(h.app.state().focus, 'home-watch');
        press(false);
        await drawUntil(() => h.app.mode() === 'lampa', 'lampa mode');
        await drawUntil(() => h.app.state().lampa.ready, 'lampa ready');
        await drawUntil(() => h.images.length > 0, 'a frame');
        assert.strictEqual(h.images[h.images.length - 1].id, 700);
        assert.strictEqual(server.url, identity.home);
        assert.strictEqual(h.app.state().status.overlay, null);
        // the page is resized to 1280 x 480 at zoom 100
        await until(() => server.viewport.pixelHeight === 480 && server.viewport.zoom === 100, 'resize');
    });
    it('rotation follows the Lampa controller axis: content -> vertical, items_line -> horizontal', async () => {
        assert.strictEqual(h.app.state().lampa.controller, 'content');
        // fake page: area grid, row 0 col 0; ArrowRight -> col 1 (items_line)
        h.app.input({ frontRotaryEncoderOperation: h.knob.k, frontRotaryEncoderPushButton: 0, frontRotaryEncoderDeflection: 4 });  // tilt right
        h.app.input(h.knob.s(0, 0));
        await until(() => server.lampa.col === 1, 'tilt right');
        await drawUntil(() => h.app.state().lampa.controller === 'items_line', 'items_line');
        h.app.input(h.knob.turn(2));
        await until(() => server.lampa.col === 3, 'rotate right on items_line');
        assert.strictEqual(server.lampa.row, 0);
    });
    it('a short press sends Enter (opens a card); a long press sends Escape', async () => {
        press(false);
        await until(() => server.lampa.screen === 'full', 'full card');
        press(true);
        await until(() => server.lampa.screen === 'main', 'back to main');
    });
    it('a long press at the Lampa root goes to the app menu; Chromium keeps running', async () => {
        press(true);
        await drawUntil(() => h.app.mode() === 'home', 'root-back -> home');
        assert.strictEqual(server.child, true);
        await step();
        assert.strictEqual(h.app.state().focus, 'home-watch');
        // long press at home returns to the running session
        press(true);
        await drawUntil(() => h.app.mode() === 'lampa', 'back to lampa');
    });
    it('drive gate (pause): moving + playing -> pause sent, full cover; OK closes the player', async () => {
        // open a card and start the player
        server.lampa.key('Enter'); server.lampa.key('Enter');
        await until(() => server.lampa.playing, 'playing');
        await drawUntil(() => h.app.state().media.playing === true, 'media playing');
        h.parked.s = { known: true, moving: true, speed: 42, grace: false };
        await drawUntil(() => !server.lampa.playing, 'paused by the gate');
        await drawUntil(() => h.app.state().status.overlay && h.app.state().status.overlay.kind === 'driving', 'driving overlay');
        await step();
        assert.strictEqual(h.app.state().focus, 'ov-ok');
        assert.deepStrictEqual(h.app.state().targets, ['ov-ok']);
        press(false);
        await until(() => server.lampa.screen === 'full', 'player closed');
        await drawUntil(() => !h.app.state().status.overlay, 'overlay gone (catalogue allowed)');
    });
    it('drive gate (audio): covers the picture but does not pause; unknown speed counts as moving', async () => {
        h.app.store.set('driveMode', 'audio');
        h.parked.s = { known: false, moving: false, speed: null, grace: false };
        server.lampa.key('Enter');
        await until(() => server.lampa.playing, 'playing');
        await drawUntil(() => h.app.state().status.overlay && h.app.state().status.overlay.kind === 'driving', 'driving overlay');
        await delay(150); await step(3);
        assert.strictEqual(server.lampa.playing, true, 'audio mode keeps playing');
        assert.strictEqual(h.app.state().drive.reason, 'unknown-speed');
        press(true);   // long press = OK: back to the catalogue
        await until(() => server.lampa.screen === 'full', 'player closed');
        server.lampa.key('Escape');
    });
    it('drive gate (allow): only after the warning flag; no cover while playing', async () => {
        assert.strictEqual(h.app.store.set('driveMode', 'allow'), false, 'allow needs allowWarned');
        h.app.store.set('allowWarned', true);
        assert.strictEqual(h.app.store.set('driveMode', 'allow'), true);
        server.lampa.key('Enter'); server.lampa.key('Enter');
        await until(() => server.lampa.playing, 'playing');
        await step(3);
        assert.strictEqual(h.app.state().drive.reason, 'allow');
        assert.strictEqual(h.app.state().status.overlay, null);
        assert.strictEqual(server.lampa.playing, true);
        server.lampa.key('Escape'); server.lampa.key('Escape');
        h.app.store.update({ driveMode: 'pause' });
        h.parked.s = { known: true, moving: false, speed: 0, grace: false };
        await until(() => server.lampa.screen === 'main', 'main');
    });
    it('an off-site page shows the bottom bar; long press returns to Lampa', async () => {
        server.lampa.area = 'menu'; server.lampa.menu = 4; server.lampa.key('Enter');      // EXTERNAL
        await drawUntil(() => h.app.state().lampa.offsite, 'offsite');
        // the off-site entry also opened a popup (like an ad): closed through closeTab
        await until(() => server.closedPopups === 1 && server.popups.length === 0, 'popup closed');
        await step();
        const o = h.app.state().status.overlay;
        assert.ok(o && o.bar && o.kind === 'offsite');
        press(true);
        await drawUntil(() => !h.app.state().lampa.offsite, 'back on lampa');
        assert.strictEqual(server.url, identity.home);
    });
    it('popup tabs are closed', async () => {
        const closed = [];
        const op = server.op.bind(server);
        server.op = m => { if (m.op === 'closeTab') closed.push(m.tabId); return op(m); };
        server.event('tabs', [{ id: 'fake-1', url: identity.home, active: true }, { id: 'pop-2', url: 'https://ads.example/', popup: true }]);
        await until(() => closed.length === 1, 'closeTab');
        assert.deepStrictEqual(closed, ['pop-2']);
        // a background tab (e.g. restored from an older session) is closed too
        server.event('tabs', [{ id: 'fake-1', url: identity.home, active: true }, { id: 'old-3', url: identity.mirror, active: false }]);
        await until(() => closed.length === 2, 'closeTab background');
        assert.deepStrictEqual(closed, ['pop-2', 'old-3']);
        server.op = op;
    });
    it('Wi-Fi: scan, choose a secure network, type the password, connect', async () => {
        h.app.go('home'); await step();
        h.app.go('wifi');
        await drawUntil(() => h.app.flow.state === 'list', 'scan done');
        await step();
        assert.ok(h.app.state().targets.indexOf('wifi-net:Дача 5G') >= 0);
        h.display.focusKey = 'tgt:wifi-net:Дача 5G';
        await step();
        press(false);
        await drawUntil(() => h.app.mode() === 'password', 'password screen');
        // type 'secret12' by running the on-screen keyboard's key targets (kb-<row>-<i>)
        const frame = h.frames[h.frames.length - 1];
        assert.ok(frame.targets.some(x => x.key === 'pw-connect') === false, 'connect disabled while empty');
        const pw = 'secret12';
        for (const ch of pw) {
            const rows = require('../src/frontend/lampa_locale').keyboardRows('en');
            const all = ['1234567890'].concat(rows);
            const r = all.findIndex(row => row.indexOf(ch) >= 0), i = all[r].indexOf(ch);
            const t = h.frames[h.frames.length - 1].targets.find(x => x.key === 'kb-' + r + '-' + i);
            assert.ok(t, 'key ' + ch);
            t.run(); await step();
        }
        await step();
        assert.ok(h.frames[h.frames.length - 1].targets.some(x => x.key === 'pw-connect'), 'connect enabled');
        h.display.focusKey = 'tgt:pw-connect';
        press(false);
        await drawUntil(() => h.app.mode() === 'wifi', 'back to Wi-Fi after connecting', 6000);
        await drawUntil(() => h.app.state().wifi && h.app.state().wifi.ssid === 'Дача 5G' && h.app.state().wifi.connected, 'connected to Дача 5G', 6000);
    });
    it('Wi-Fi: a wrong password keeps the password screen with the error; the field is cleared', async () => {
        h.app.go('wifi');
        await drawUntil(() => h.app.flow.state === 'list' && h.app.state().targets.indexOf('wifi-net:iPhone (Анна)') >= 0, 'list');
        h.display.focusKey = 'tgt:wifi-net:iPhone (Анна)';
        await step();
        press(false);
        await drawUntil(() => h.app.mode() === 'password', 'password screen');
        const all = ['1234567890'].concat(require('../src/frontend/lampa_locale').keyboardRows('en'));
        for (const ch of 'wrongpass') {
            const r = all.findIndex(row => row.indexOf(ch) >= 0);
            h.frames[h.frames.length - 1].targets.find(x => x.key === 'kb-' + r + '-' + all[r].indexOf(ch)).run();
            await step();
        }
        h.display.focusKey = 'tgt:pw-connect';
        press(false);
        await drawUntil(() => h.app.flow.state === 'password' && h.app.flow.errorKey === 'wifi.err.password', 'wrong password reported', 6000);
        assert.strictEqual(h.app.mode(), 'password');
        assert.ok(!h.frames[h.frames.length - 1].targets.some(x => x.key === 'pw-connect'), 'field cleared: connect disabled');
        press(true);
        await drawUntil(() => h.app.mode() === 'wifi', 'long press: back to Wi-Fi');
    });
    it('settings: zoom 125 is stored and resizes the page; long press goes back home', async () => {
        h.app.go('settings'); await step();
        h.display.focusKey = 'tgt:set-zoom'; await step();
        press(false); await step();
        assert.strictEqual(h.app.store.get('zoom'), 125);
        const saved = JSON.parse(fs.readFileSync(path.join(dir, 'lampa-state.json'), 'utf8'));
        assert.strictEqual(saved.zoom, 125);
        assert.strictEqual(saved.driveMode, 'pause');
        press(true);
        await drawUntil(() => h.app.mode() === 'home', 'home');
        h.app.go('lampa');
        await drawUntil(() => server.viewport.zoom === 125 && server.viewport.width === 1024, 'zoom 125 resize');
    });
    it('overlay actions: mirror / mainServer navigate within the two allowed sites', async () => {
        await drawUntil(() => h.app.mode() === 'lampa' && h.app.state().lampa.ready, 'lampa');
        h.app.act('mirror');
        await drawUntil(() => server.url === identity.mirror && h.app.state().lampa.ready, 'mirror loaded');
        assert.strictEqual(h.app.state().serverNow, identity.mirror);
        assert.strictEqual(h.app.store.get('server'), identity.home, 'the overlay switch is not persisted');
        h.app.act('mainServer');
        await drawUntil(() => server.url === identity.home, 'back on lampa.mx');
    });
    it('the "Сервер" setting applies with no session running, although the backend restores the old tabs', async () => {
        await h.app.client.stop('test');
        await until(() => !server.child, 'session stopped');
        h.app.go('home'); await step();
        // like browser_session.start(): saved tabs restored, the start URL ignored
        const startPage = server.startPage.bind(server);
        server.startPage = (url, o) => startPage(identity.home, o);
        h.app.go('settings'); await step();
        h.display.focusKey = 'tgt:set-server'; await step();
        press(false); await step();
        assert.strictEqual(h.app.store.get('server'), identity.mirror);
        h.app.go('lampa');
        await drawUntil(() => server.url === identity.mirror && h.app.state().lampa.ready, 'mirror opened after the restore');
        server.startPage = startPage;
        h.app.store.set('server', identity.home);
    });
    it('a long hold without level 2 still goes back (time fallback in rotary.js)', async () => {
        await drawUntil(() => h.app.mode() === 'lampa', 'lampa');
        h.app.go('settings'); await step();
        h.app.input(h.knob.s(1, 0));
        await delay(850); await step();
        assert.strictEqual(h.app.mode(), 'home');
        h.app.input(h.knob.s(0, 0)); await step();
        assert.strictEqual(h.app.mode(), 'home', 'the release does not also press');
    });
    it('the backend gets a BCP 47 locale (ru_RU -> ru-RU); backend errors become a localized note', async () => {
        assert.strictEqual(server.locale, 'ru-RU');
        h.app.go('lampa');
        await drawUntil(() => h.app.state().lampa.ready, 'lampa again');
        const op = server.op.bind(server);
        server.op = m => { if (m.op === 'reload') throw new Error('Webseite hat gewechselt'); return op(m); };
        h.app.act('reload');
        await drawUntil(() => h.app.state().note === 'app.note.failed', 'localized note');
        server.op = op;
        assert.strictEqual(h.app.state().lampa.ready, true, 'a failed reload does not leave the loading cover');
        assert.ok(/Webseite hat gewechselt/.test(JSON.stringify(h.app.state().about.diag)), 'raw text in About');
    });
});

describe('lampa_app.onSite', () => {
    const { onSite } = require('../src/frontend/lampa_app');
    it('accepts lampa.mx and the GitHub mirror path, rejects other sites', () => {
        assert.strictEqual(onSite('http://lampa.mx/'), true);
        assert.strictEqual(onSite('http://lampa.mx/?card=1#x'), true);
        assert.strictEqual(onSite('https://yumata.github.io/lampa/index.html'), true);
        assert.strictEqual(onSite('https://yumata.github.io/other/'), false);
        assert.strictEqual(onSite('https://example.com/'), false);
        assert.strictEqual(onSite(''), null);
        assert.strictEqual(onSite('about:blank'), null);
    });
});
