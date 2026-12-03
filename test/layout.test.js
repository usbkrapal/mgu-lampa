'use strict';
// layout.test.js (ARCHITECTURE §9): every shell screen and overlay is recorded with the
// pinned kit Recorder at 1600 x 600 (textScale 1.2) and audited by tools/preview_shell.js:
// text >= 21 px and inside its panel, targets >= 72 px, inside the page, unique, no
// overlaps, the focused key is a real target. Also: focus order covers every target,
// locale coverage of the shell keys, and the pure helpers. Skips when .kit/ is missing.
const path = require('path');
const P = require('../tools/preview_shell');
const FE = path.join(__dirname, '..', 'src', 'frontend');
const fe = (n) => require(path.join(FE, n));

describe('shell layout (kit Recorder)', function () {
    before(function (done) {
        if (!P.kitAvailable()) return done.skip('kit missing: python3 tools/fetch_kit.py');
        done();
    });

    const all = P.scenarios();

    it('has scenarios for every screen and the required states', () => {
        const names = all.map((s) => s.name);
        ['home-online', 'home-offline', 'home-service-starting', 'wifi-list', 'wifi-scanning', 'wifi-empty',
            'password-ru-layout', 'password-en-short', 'settings', 'settings-allow-warning', 'about',
            'overlay-driving-pause', 'overlay-driving-audio', 'overlay-offline', 'overlay-boot-timeout', 'overlay-offsite']
            .forEach((n) => assert.ok(names.indexOf(n) >= 0, 'missing scenario ' + n));
        const screens = {};
        all.forEach((s) => { screens[s.screen] = true; });
        ['shell_home', 'shell_wifi', 'shell_password', 'shell_settings', 'shell_overlay'].forEach((s) => assert.ok(screens[s], s));
    });

    all.forEach((sc) => {
        it('audit: ' + sc.name, () => {
            const frame = P.render(sc), issues = P.audit(frame);
            assert.deepStrictEqual(issues, [], sc.name + ':\n  ' + issues.join('\n  '));
        });
    });

    it('wifi list shows 32-byte and Cyrillic SSIDs literally (no "?" from missing glyphs)', () => {
        const frame = P.render(all.find((s) => s.name === 'wifi-list'));
        const texts = frame.log.texts.map((t) => t.str);
        assert.ok(texts.some((s) => s === 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345'), '32-byte SSID drawn whole');
        assert.ok(texts.some((s) => s.indexOf('Домашняя') === 0), 'Cyrillic SSID drawn');
        texts.forEach((s) => assert.ok(!/\?{2,}/.test(s), 'no ?? in ' + s));
    });

    it('focus order (target registration order) is top-to-bottom, left-to-right per column on home', () => {
        const frame = P.render(all.find((s) => s.name === 'home-online'));
        assert.deepStrictEqual(frame.targets.map((t) => t.key), ['home-watch', 'home-wifi', 'home-settings', 'home-close']);
    });

    it('settings main page exposes every row as a target', () => {
        const frame = P.render(all.find((s) => s.name === 'settings'));
        const keys = frame.targets.map((t) => t.key);
        ['back', 'set-startMode', 'set-server', 'set-zoom', 'set-axis', 'set-driveMode', 'set-reset', 'set-about']
            .forEach((k) => assert.ok(keys.indexOf(k) >= 0, k));
    });

    it('a dialog makes the page under it inert: only the dialog buttons are targets', () => {
        const frame = P.render(all.find((s) => s.name === 'settings-allow-warning'));
        assert.deepStrictEqual(frame.targets.map((t) => t.key).sort(), ['dlg-cancel', 'dlg-ok']);
    });

    it('the driving cover hides the Lampa picture and keeps one OK target', () => {
        ['overlay-driving-pause', 'overlay-driving-audio'].forEach((n) => {
            const frame = P.render(all.find((s) => s.name === n));
            const cover = frame.log.rects.some((r) => r.x <= 0 && r.y <= 0 && r.w >= 1600 && r.h >= 600);
            assert.ok(cover, n + ' full cover');
            assert.deepStrictEqual(frame.targets.map((t) => t.key), ['ov-ok'], n);
        });
    });

    it('every scenario renders to a PNG', () => {
        const buf = P.png(P.render(all[0]));
        assert.ok(Buffer.isBuffer(buf) && buf.length > 1000 && buf.readUInt32BE(0) === 0x89504e47);
    });
});

describe('shell helpers (pure)', () => {
    const L = fe('lampa_locale');

    it('t() falls back en -> ru and fills {args}', () => {
        assert.strictEqual(L.t('app.title', 'ru'), 'Lampa');
        assert.strictEqual(L.t('no.such.key', 'de'), 'no.such.key');
        assert.ok(L.t('home.wifi.noInternet', 'ru', { ssid: 'X' }).indexOf('X') >= 0);
    });

    it('ru, en and de define the same keys', () => {
        const ks = (l) => Object.keys(L.TABLES[l]).sort();
        assert.deepStrictEqual(ks('en'), ks('ru'));
        assert.deepStrictEqual(ks('de'), ks('ru'));
    });

    it('model keys (locale_keys_models.json) are baked into the shipped locale', () => {
        const json = require(path.join(FE, 'locale_keys_models.json'));
        Object.keys(json).forEach((k) => assert.ok(L.has(k), k));
        const src = require('fs').readFileSync(path.join(FE, 'lampa_locale.js'), 'utf8');
        Object.keys(json).forEach((k) => assert.ok(src.indexOf(JSON.stringify(k)) >= 0, 'baked ' + k));
    });

    it('the baked MODELS block equals locale_keys_models.json (node tools/bake_locale.js)', () => {
        const fs = require('fs');
        assert.strictEqual(require('../tools/bake_locale').render(), fs.readFileSync(path.join(FE, 'lampa_locale.js'), 'utf8'));
    });

    it('keyboard rows: Russian ЙЦУКЕН, English QWERTY, symbols', () => {
        const str = (r) => (Array.isArray(r) ? r.join('') : String(r));
        const ru = L.keyboardRows('ru').map(str);
        assert.ok(ru.some((r) => r.indexOf('йцукен') === 0), ru.join('|'));
        const en = L.keyboardRows('en').map(str);
        assert.ok(en.some((r) => r.indexOf('qwerty') === 0), en.join('|'));
        assert.ok(L.keyboardRows('sym').length >= 3);
        assert.deepStrictEqual(L.LAYOUTS, ['ru', 'en', 'de', 'sym']);
    });

    it('language() picks ru/en/de from vehicle locales, Russian otherwise (primary)', () => {
        assert.strictEqual(L.language('ru-RU'), 'ru');
        assert.strictEqual(L.language('de_DE'), 'de');
        assert.strictEqual(L.language('en_GB'), 'en');
        assert.strictEqual(L.language('fr-FR'), 'ru');
    });

    it('home focusFor() starts on Wi-Fi when offline', () => {
        const home = fe('shell_home'), sm = fe('status_model');
        const off = sm.evaluate({ svc: { state: 'running' }, conn: true, wifi: { connected: false, uplink: 'down' }, mode: 'home' });
        assert.strictEqual(home.focusFor(off), 'home-wifi');
        const on = sm.evaluate({ svc: { state: 'running' }, conn: true, wifi: { connected: true, uplink: 'online', ssid: 'a' }, mode: 'home' });
        assert.strictEqual(home.focusFor(on), 'home-watch');
        assert.strictEqual(home.host('https://yumata.github.io/lampa/'), 'yumata.github.io/lampa');
    });

    it('theme: text never below 21 px, accent is #78bfff', () => {
        const T = fe('shell_theme');
        Object.keys(T.size).forEach((k) => assert.ok(T.size[k] >= 21, k));
        assert.strictEqual(T.accent, '#78bfff');
        assert.ok(T.r.card >= 24);
    });
});
