#!/usr/bin/env node
'use strict';
// Renders every shell screen and overlay state to PNGs (PC only, no emulator):
//
//   node tools/preview_shell.js [--out DIR] [name-filter ...]
//
// Default DIR is .dev/preview. Needs the pinned kit in .kit/ (python3 tools/fetch_kit.py).
// The kit runtime's Recorder/Canvas are staged into .dev/shell-kit/ with the Ubuntu
// atlases from assets/ui-fonts (as build_store.py does for the car), the frame is
// recorded exactly as on the car (1600 x 520 + 80 extra, textScale 1.2), played back
// in software and saved. The focused target gets the display's own focus ring
// (browser_layout.js: #ff5b52, 2.5 device px, radius 8 device px).
//
// Every frame is also audited (layout.test.js runs the same audit):
//   - text >= 21 px, inside the page, and inside the card/button it starts in;
//   - targets >= 72 px on the short side, inside the page, unique keys, no overlaps.
//
// Module use: const P = require('./tools/preview_shell');
//   P.kitAvailable() P.stageKit() P.scenarios() P.render(scenario) P.audit(frame) P.png(frame)

const fs = require('fs'), path = require('path');

const ROOT = path.resolve(__dirname, '..');
const KIT = path.join(ROOT, '.kit', 'kit', 'runtime');
const STAGE = path.join(ROOT, '.dev', 'shell-kit');
const FE = path.join(ROOT, 'src', 'frontend');
const PAGE_W = 1600, PAGE_H = 520, EXTRA = 80, TEXT_SCALE = 1.2, IMAGE = 700;

function kitAvailable() { return fs.existsSync(path.join(KIT, 'record.js')); }

function mkdirp(dir) {
    if (fs.existsSync(dir)) return;
    mkdirp(path.dirname(dir));
    fs.mkdirSync(dir);
}

function copy(from, to) { mkdirp(path.dirname(to)); fs.copyFileSync(from, to); }

let staged = null;
function stageKit() {
    if (staged) return staged;
    if (!kitAvailable()) throw new Error('kit missing: run python3 tools/fetch_kit.py');
    const rt = path.join(STAGE, 'runtime');
    ['record.js', 'canvas.js', 'fonts.js', 'i18n.js', 'locale.json'].forEach((f) => copy(path.join(KIT, f), path.join(rt, f)));
    fs.readdirSync(path.join(KIT, 'fonts')).forEach((f) => copy(path.join(KIT, 'fonts', f), path.join(rt, 'fonts', f)));
    ['label.json', 'bold.json', 'light.json'].forEach((f) => copy(path.join(ROOT, 'assets', 'ui-fonts', f), path.join(rt, 'fonts', f)));
    staged = { record: require(path.join(rt, 'record.js')), canvas: require(path.join(rt, 'canvas.js')) };
    return staged;
}

function fe(name) { return require(path.join(FE, name)); }

/* ---------- synthetic Lampa page (the pixel image under the overlays) ---------- */
let pageImage = null;
function lampaImage(record) {
    if (pageImage) return pageImage;
    const w = 1280, h = 480, d = Buffer.alloc(w * h * 4);
    const rect = (x, y, rw, rh, c) => {
        for (let yy = Math.max(0, y); yy < Math.min(h, y + rh); yy++)
            for (let xx = Math.max(0, x); xx < Math.min(w, x + rw); xx++) { const i = (yy * w + xx) * 4; d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255; }
    };
    rect(0, 0, w, h, [24, 26, 33]);
    rect(0, 0, 210, h, [31, 34, 42]);
    for (let i = 0; i < 8; i++) rect(24, 40 + i * 48, 150, 18, i === 1 ? [220, 220, 225] : [110, 116, 128]);
    const hues = [[120, 70, 60], [60, 90, 130], [90, 120, 80], [140, 110, 60], [80, 70, 130], [60, 120, 125]];
    for (let r = 0; r < 2; r++) {
        rect(240, 30 + r * 225, 220, 14, [200, 202, 210]);
        for (let c = 0; c < 6; c++) rect(240 + c * 172, 60 + r * 225, 156, 170, hues[(c + r * 2) % 6]);
    }
    record.setImage(IMAGE, w, h, d);
    pageImage = true;
    return pageImage;
}

/* ---------- recording with a call log ---------- */
function instrument(rec) {
    const log = { texts: [], rects: [] };
    const text = rec.text.bind(rec), rr = rec.roundRect.bind(rec), fr = rec.fillRect.bind(rec);
    rec.text = function (str, x, y, size, color, opts) {
        const w = text(str, x, y, size, color, opts);
        const align = opts && opts.align, x0 = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
        log.texts.push({ str: String(str), x: x0, y: y - size * 0.76, w: w, h: size * 0.98, size: size, baseline: y, seq: log.rects.length });
        return w;
    };
    rec.roundRect = function (x, y, w, h, r, c) { log.rects.push({ x: x, y: y, w: w, h: h, r: r }); return rr(x, y, w, h, r, c); };
    rec.fillRect = function (x, y, w, h, c) { log.rects.push({ x: x, y: y, w: w, h: h, r: 0, flat: true }); return fr(x, y, w, h, c); };
    return log;
}

function render(sc) {
    const K = stageKit(), T = fe('shell_theme');
    const rec = new K.record.Recorder(PAGE_W, PAGE_H, { textScale: TEXT_SCALE });
    rec.extra = EXTRA;
    rec.clear(T.bg);
    if (sc.page) { lampaImage(K.record); rec.image(IMAGE, 0, 0, PAGE_W, PAGE_H + EXTRA); }
    const log = instrument(rec);
    const state = Object.assign({ lang: 'ru', now: 1700000000000 }, sc.state || {});
    const actions = new Proxy({}, { get: (o, k) => (k === 'then' ? undefined : () => {}) });
    fe(sc.screen).draw(rec, T, state, actions);
    return { name: sc.name, rec: rec, log: log, targets: rec.targets.slice(), focus: state.focus ? String(state.focus).replace(/^tgt:/, '') : '', K: K, T: T };
}

function png(frame) {
    const K = frame.K, cv = new K.canvas.Canvas(PAGE_W, PAGE_H + EXTRA);
    K.record.play(frame.rec.words(), cv);
    const q = frame.targets.find((t) => t.key === frame.focus);
    if (q) { const k = 1 / TEXT_SCALE; cv.strokeRoundRect(q.x + 2 * k, q.y + 2 * k, q.w - 4 * k, q.h - 4 * k, 8 * k, 2.5 * k, frame.T.focusRing); }
    return cv.png();
}

/* ---------- audit ---------- */
function inside(a, b, pad) { return a.x >= b.x + pad - 0.5 && a.y >= b.y + pad * 0.25 - 0.5 && a.x + a.w <= b.x + b.w - pad + 0.5 && a.y + a.h <= b.y + b.h + 0.5; }
function contains(b, px, py) { return px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h; }

function audit(frame) {
    const T = frame.T, H = PAGE_H + EXTRA, issues = [], page = { x: 0, y: 0, w: PAGE_W, h: H };
    const big = (r) => r.w * r.h >= PAGE_W * H * 0.8;
    frame.log.texts.forEach((t) => {
        const id = JSON.stringify(t.str.slice(0, 40));
        if (t.size < T.minText) issues.push('text ' + id + ' size ' + t.size + ' < ' + T.minText);
        if (!inside(t, page, 0)) issues.push('text ' + id + ' leaves the page');
        // the smallest surface drawn before the text that holds its start point
        const ax = t.x + 1, ay = t.baseline - t.size * 0.3;
        let box = null, from = 0;
        frame.log.rects.slice(0, t.seq).forEach((r, i) => { if (big(r)) from = i + 1; });     // a scrim hides what is under it
        frame.log.rects.slice(from, t.seq).forEach((r) => {
            if (big(r) || r.w < 60 || r.h < 30 || !contains(r, ax, ay)) return;
            if (!box || r.w * r.h < box.w * box.h) box = r;
        });
        if (box && !inside(t, box, Math.min(12, box.r || 0))) issues.push('text ' + id + ' overflows its panel ' + [box.x, box.y, box.w, box.h].map(Math.round).join(','));
        if (!box && (t.x < T.margin - 20 || t.x + t.w > PAGE_W - T.margin + 20)) issues.push('text ' + id + ' outside the page margins');
    });
    const seen = {};
    frame.targets.forEach((t, i) => {
        if (seen[t.key]) issues.push('duplicate target key ' + t.key);
        seen[t.key] = true;
        if (Math.min(t.w, t.h) < T.tapMin) issues.push('target ' + t.key + ' ' + Math.round(t.w) + 'x' + Math.round(t.h) + ' < ' + T.tapMin);
        if (!inside(t, page, 0)) issues.push('target ' + t.key + ' leaves the page');
        if (typeof t.run !== 'function') issues.push('target ' + t.key + ' has no run()');
        for (let j = i + 1; j < frame.targets.length; j++) {
            const o = frame.targets[j];
            const ix = Math.min(t.x + t.w, o.x + o.w) - Math.max(t.x, o.x), iy = Math.min(t.y + t.h, o.y + o.h) - Math.max(t.y, o.y);
            if (ix > 0.5 && iy > 0.5) issues.push('targets overlap: ' + t.key + ' / ' + o.key);
        }
    });
    if (frame.focus && !seen[frame.focus]) issues.push('focus ' + frame.focus + ' is not a target');
    return issues;
}

/* ---------- scenarios ---------- */
function networks() {
    return [
        { ssid: 'iPhone Ивана', signal: -48, secure: true, saved: true, current: true },
        { ssid: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345', signal: -58, secure: true, saved: false, current: false },     // 32 bytes
        { ssid: 'Домашняя сеть 5G', signal: -63, secure: true, saved: true, current: false },                       // 31 bytes
        { ssid: 'Кафе_Гость', signal: -71, secure: false, saved: false, current: false },
        { ssid: 'FRITZ!Box 7590 XY', signal: -77, secure: true, saved: false, current: false },
        { ssid: 'WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW', signal: -81, secure: true, saved: false, current: false },     // widest 32 bytes
        { ssid: 'AndroidAP_3c1f', signal: -86, secure: true, saved: false, current: false },
        { ssid: 'Free WiFi', signal: -90, secure: false, saved: false, current: false }
    ];
}

function scenarios() {
    const sm = fe('status_model');
    fe('lampa_app');                     // its app.* strings (About status lines, notes)
    const online = { supported: true, ssid: 'iPhone Ивана', saved: true, savedList: ['iPhone Ивана'], joining: false, connected: true, error: '', link: 'online', uplink: 'online', signal: -48, ip: '172.20.10.3' };
    const offline = { supported: true, ssid: '', saved: true, savedList: ['iPhone Ивана'], joining: false, connected: false, error: '', link: 'down', uplink: 'down' };
    const evalIn = (mode, extra) => sm.evaluate(Object.assign({ svc: { state: 'running' }, conn: true, wifi: online, mode: mode, lampa: { ready: true } }, extra || {}));
    const home = (name, st) => ({ name: name, screen: 'shell_home', state: Object.assign({ focus: 'home-watch', server: 'http://lampa.mx/', wifi: online, status: evalIn('home') }, st) });
    const list = [
        home('home-online', {}),
        home('home-online-en', { lang: 'en', focus: 'home-wifi' }),
        home('home-online-de', { lang: 'de', focus: 'home-settings', session: true }),
        home('home-offline', { wifi: offline, status: evalIn('home', { wifi: offline }), focus: 'home-wifi' }),
        home('home-service-starting', { status: sm.evaluate({ svc: { state: 'starting' }, conn: false, mode: 'home' }), wifi: null }),
        home('home-service-missing', { status: sm.evaluate({ svc: null, conn: false, mode: 'home' }), wifi: null, focus: 'home-close' }),
        home('home-mirror', { server: 'https://yumata.github.io/lampa/', session: true })
    ];
    const wm = fe('wifi_model');
    const nets = wm.sortNetworks(networks(), online);
    const many = wm.sortNetworks(networks().concat(Array.from({ length: 24 }, (x, i) => ({ ssid: 'Сеть-' + (i + 1) + ' ' + 'ж'.repeat(i % 9), signal: -50 - i * 2, secure: i % 3 !== 0 }))), online);
    const wifi = (name, st) => ({ name: name, screen: 'shell_wifi', state: Object.assign({ focus: 'wifi-net:iPhone Ивана', wifi: online, networks: nets, canForget: true, probe: { https: true, dns: true } }, st) });
    list.push(
        wifi('wifi-list', {}),
        wifi('wifi-list-en', { lang: 'en', focus: 'wifi-net:ABCDEFGHIJKLMNOPQRSTUVWXYZ012345', canForget: false, probe: null }),
        wifi('wifi-list-page2', { networks: many, page: 2, focus: 'wifi-next' }),
        wifi('wifi-scanning', { networks: [], scanning: true, focus: 'back' }),
        wifi('wifi-scanning-with-list', { scanning: true, focus: 'wifi-net:Кафе_Гость' }),
        wifi('wifi-empty', { networks: [], wifi: offline, focus: 'wifi-scan' }),
        wifi('wifi-offline-saved', { wifi: offline, networks: wm.sortNetworks(networks().map((n) => Object.assign({}, n, { current: false })), offline), focus: 'wifi-reconnect' }),
        wifi('wifi-joining', { wifi: Object.assign({}, offline, { joining: true, ssid: 'Домашняя сеть 5G' }), flow: { state: 'connecting', networks: nets, target: { ssid: 'Домашняя сеть 5G' }, busy: true } }),
        wifi('wifi-failed', { wifi: offline, flow: { state: 'failed', networks: nets, target: { ssid: 'FRITZ!Box 7590 XY' }, errorKey: 'wifi.err.password' }, focus: 'wifi-reconnect' }),
        wifi('wifi-no-https', { probe: { https: false, error: 'getaddrinfo ENOTFOUND lampa.mx' }, focus: 'wifi-check' }),
        wifi('wifi-unsupported', { wifi: { supported: false, error: 'uplink not started' }, networks: [], focus: 'back' }),
        wifi('wifi-de', { lang: 'de', focus: 'wifi-forget' })
    );
    const pwm = fe('shell_password');
    const pv = (ssid, password, show, layout, shift) => { const v = pwm.create(ssid, { layout: layout }); v.password = password; v.show = !!show; v.kb.shift = !!shift; return v; };
    const pw = (name, st) => ({ name: name, screen: 'shell_password', state: Object.assign({ focus: 'kb-1-0' }, st) });
    list.push(
        pw('password-en-short', { view: pv('FRITZ!Box 7590 XY', 'abc12', false, 'en') }),
        pw('password-ru-layout', { view: pv('Домашняя сеть 5G', 'Secret-2024', false, 'ru'), focus: 'kb-2-3' }),
        pw('password-shift-shown', { view: pv('ABCDEFGHIJKLMNOPQRSTUVWXYZ012345', 'Correct Horse Battery', true, 'en', true), focus: 'pw-connect' }),
        pw('password-symbols', { view: pv('WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW', 'p@ss', false, 'sym'), focus: 'kb-layout' }),
        pw('password-long-shown', { view: pv('AndroidAP_3c1f', 'x'.repeat(30) + 'TAILEND-' + 'y'.repeat(25), true, 'en'), focus: 'kb-back' }),
        pw('password-long-masked', { view: pv('AndroidAP_3c1f', 'z'.repeat(63), false, 'en') }),
        pw('password-cyrillic', { view: pv('Кафе', 'пароль123', true, 'ru'), focus: 'kb-space' }),
        pw('password-wrong', { view: pv('FRITZ!Box 7590 XY', 'wrongpass1', false, 'en'), errorKey: 'wifi.err.password', focus: 'pw-show' }),
        // as lampa_app.submitPassword leaves it: the text gone, only its length kept
        pw('password-busy', { view: Object.assign(pv('FRITZ!Box 7590 XY', '', false, 'en'), { sentLength: 9 }), busy: true, focus: 'pw-cancel' }),
        pw('password-de', { lang: 'de', view: pv('FRITZ!Box 7590 XY', '', false, 'en'), focus: 'kb-shift' })
    );
    const store = { startMode: 'menu', axis: 'auto', zoom: 100, server: 'http://lampa.mx/', driveMode: 'pause', allowWarned: false };
    const sv = (page, dialog, reset, err) => ({ page: page || 'main', dialog: dialog || null, reset: reset || null, resetError: err || '' });
    const about = {
        versions: { app: '0.1.0', runtime: '0.1.0', engine: '0.1.0', chromium: '156.0.7562.0' }, experimental: true,
        audio: { key: 'app.audio.connected', tone: 'ok' }, uplink: { key: 'app.uplink.online', args: { ssid: 'iPhone Ивана' }, tone: 'ok' },
        service: { key: 'app.service.running', args: { pid: 2817 }, tone: 'ok' }, lampa: { key: 'app.lampa.ready', args: { controller: 'content' }, tone: 'ok' },
        diag: [['diag.generation', '14'], ['diag.lastError', 'diag.none'], ['diag.uptime', '00:42:17'], ['diag.log', 'journalctl -u mgu-lampa-backend']]
    };
    const set = (name, st) => ({ name: name, screen: 'shell_settings', state: Object.assign({ focus: 'set-startMode', store: store, view: sv(), about: about }, st) });
    list.push(
        set('settings', {}),
        set('settings-audio-mirror', { store: Object.assign({}, store, { driveMode: 'audio', server: 'https://yumata.github.io/lampa/', zoom: 125, axis: 'horizontal', startMode: 'lampa' }), focus: 'set-driveMode' }),
        set('settings-allow', { store: Object.assign({}, store, { driveMode: 'allow', allowWarned: true }), focus: 'set-about' }),
        set('settings-en', { lang: 'en', focus: 'set-axis', store: Object.assign({}, store, { axis: 'horizontal' }) }),
        set('settings-de', { lang: 'de', focus: 'set-reset', store: Object.assign({}, store, { axis: 'horizontal', driveMode: 'audio', server: 'https://yumata.github.io/lampa/' }) }),
        set('settings-allow-warning', { view: sv('main', 'allow'), focus: 'dlg-cancel', store: Object.assign({}, store, { driveMode: 'audio' }) }),
        set('settings-allow-warning-de', { lang: 'de', view: sv('main', 'allow'), focus: 'dlg-ok' }),
        set('settings-reset-confirm1', { view: sv('main', 'reset1'), focus: 'dlg-cancel' }),
        set('settings-reset-confirm2', { view: sv('main', 'reset2'), focus: 'dlg-ok' }),
        set('settings-reset-busy', { view: sv('main', 'reset', 'busy'), focus: '' }),
        set('settings-reset-done', { view: sv('main', 'reset', 'done'), focus: 'dlg-ok' }),
        set('settings-reset-failed', { view: sv('main', 'reset', 'failed', 'clearBrowserData: backend not connected (ECONNREFUSED /var/opt/mgu-lampa/data/backend.sock)'), focus: 'dlg-ok' }),
        set('about', { view: sv('about'), focus: 'back' }),
        set('about-unknown-en', { lang: 'en', view: sv('about'), focus: 'back', about: { versions: { app: '0.1.0' }, audio: { key: 'app.audio.default', tone: 'warn' }, uplink: { key: 'app.uplink.searching', tone: 'warn' }, service: { key: 'app.service.state.failed', tone: 'crit' },
            diag: [['diag.generation', '3'], ['diag.lastError', 'backend exited with code 1 after 3 restarts (see journalctl)'], ['diag.uptime', '00:00:41'], ['diag.log', 'journalctl -u mgu-lampa-backend']] } }),
        set('about-de', { lang: 'de', view: sv('about'), focus: 'about-audio', about: Object.assign({}, about, { uplink: { key: 'app.uplink.down', tone: 'crit' }, service: { key: 'app.service.state.waiting_for_app', tone: 'crit' } }) })
    );
    const shown = (input) => sm.evaluate(Object.assign({ svc: { state: 'running' }, conn: true, wifi: online, mode: 'lampa', lampa: { ready: true } }, input));
    const playing = { playing: true, player: true };
    const ovl = (name, status, st) => {
        const ofocus = fe('shell_overlay').focusFor(status);
        return { name: name, screen: 'shell_overlay', page: true, state: Object.assign({ status: status, focus: ofocus || '' }, st) };
    };
    list.push(
        ovl('overlay-starting', shown({ svc: { state: 'starting' }, conn: false })),
        ovl('overlay-loading', shown({ lampa: { ready: false } })),
        ovl('overlay-service-missing', shown({ svc: null, conn: false })),
        ovl('overlay-waiting-app', shown({ svc: { state: 'waiting_for_app' } })),
        ovl('overlay-service-failed-engine', shown({ svc: { state: 'setup_failed', error: 'browser engine missing: /var/opt/mgu-browser-engine/current/engine' } })),
        ovl('overlay-service-failed', shown({ svc: { state: 'backend_exited', error: 'backend exited with code 1 after 3 restarts (see /var/opt/mgu-lampa/data/logs/backend.log for details)' } })),
        ovl('overlay-offline', shown({ wifi: offline })),
        ovl('overlay-offline-en', shown({ wifi: offline }), { lang: 'en' }),
        ovl('overlay-no-https', shown({ probe: { https: false, dns: false, error: 'getaddrinfo EAI_AGAIN lampa.mx' } })),
        ovl('overlay-boot-timeout', shown({ lampa: { ready: false, bootTimeout: true } })),
        ovl('overlay-boot-timeout-mirror-de', shown({ lampa: { ready: false, bootTimeout: true, noNetwork: true }, onMirror: true }), { lang: 'de' }),
        ovl('overlay-fault', shown({ fault: 'Chromium crashed (SIGSEGV) in renderer process 3; restarting may help' })),
        ovl('overlay-offsite', shown({ lampa: { ready: true, offsite: true } })),
        ovl('overlay-offsite-de', shown({ lampa: { ready: true, offsite: true } }), { lang: 'de' }),
        ovl('overlay-driving-pause', shown({ driveMode: 'pause', parked: { known: true, moving: true }, media: playing }), { speed: 42, driveMode: 'pause' }),
        ovl('overlay-driving-audio', shown({ driveMode: 'audio', parked: { known: true, moving: true }, media: playing }), { speed: 87.4, driveMode: 'audio' }),
        ovl('overlay-driving-unknown', shown({ driveMode: 'pause', parked: { known: false }, media: playing }), { speed: null, driveMode: 'pause' }),
        ovl('overlay-driving-en', shown({ driveMode: 'pause', parked: { known: true, moving: true }, media: playing }), { lang: 'en', speed: 12, driveMode: 'pause' }),
        ovl('overlay-driving-audio-de', shown({ driveMode: 'audio', parked: { known: true, moving: true }, media: playing }), { lang: 'de', speed: 30, driveMode: 'audio' }),
        ovl('overlay-none', shown({}))
    );
    return list;
}

/* ---------- CLI ---------- */
function main(argv) {
    let out = path.join(ROOT, '.dev', 'preview');
    const filters = [];
    for (let i = 0; i < argv.length; i++) { if (argv[i] === '--out') out = path.resolve(argv[++i]); else filters.push(argv[i]); }
    mkdirp(out);
    let bad = 0;
    scenarios().filter((s) => !filters.length || filters.some((f) => s.name.indexOf(f) >= 0)).forEach((sc) => {
        const frame = render(sc), issues = audit(frame);
        fs.writeFileSync(path.join(out, sc.name + '.png'), png(frame));
        console.log((issues.length ? 'FAIL ' : 'ok   ') + sc.name + (issues.length ? '\n     ' + issues.join('\n     ') : ''));
        if (issues.length) bad++;
    });
    console.log('wrote ' + out);
    return bad ? 1 : 0;
}

module.exports = { kitAvailable, stageKit, scenarios, render, audit, png, networks };
if (require.main === module) process.exitCode = main(process.argv.slice(2));
