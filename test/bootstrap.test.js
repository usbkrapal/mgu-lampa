'use strict';
// src/backend/lampa_bootstrap.js: the page-side bootstrap runs in `vm` with a
// fake window/location/localStorage/document and fake timers (ARCHITECTURE §9).
// When a Lampa source checkout is available (env LAMPA_SRC, or ./.lampa-src
// holding lampa-source/ and lampa/), the hook is also exercised against the
// REAL Lampa Keypad + Subscribe modules and the real Arrays.extend merge of
// window.lampa_settings. Lampa (GPL) is only read at test time, never copied.
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const { describe, it } = require('./run');
const Bootstrap = require('../src/backend/lampa_bootstrap');

const ROOT = path.resolve(__dirname, '..');
const LAMPA = [process.env.LAMPA_SRC, path.join(ROOT, '.lampa-src')].filter(Boolean)
    .find(dir => fs.existsSync(path.join(dir, 'lampa-source', 'src', 'core', 'keypad.js')));
const LSRC = LAMPA ? path.join(LAMPA, 'lampa-source', 'src') : null;

// ---- fake page environment ----
function classList(initial) {
    const set = new Set(initial || []);
    return { contains: c => set.has(c), add: c => set.add(c), remove: c => set.delete(c) };
}
function makeStorage(initial, failing) {
    const data = Object.assign({}, initial || {});
    return {
        data: data,
        getItem(k) { if (failing) throw new Error('denied'); return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
        setItem(k, v) { if (failing) throw new Error('denied'); data[k] = String(v); }
    };
}
function makePage(opts) {
    const o = opts || {};
    const clock = { now: 1000000, timers: [], seq: 0 };
    const sent = [];
    const selectors = o.selectors || {};
    const win = {
        location: { hostname: o.host || 'lampa.mx', pathname: o.path || '/' },
        localStorage: makeStorage(o.storage, o.storageFails),
        document: {
            body: { classList: classList(o.bodyClasses) },
            querySelector: sel => selectors[sel] || null
        },
        Date: { now: () => clock.now },
        setInterval(fn, ms) { const t = { id: ++clock.seq, fn: fn, ms: ms, next: clock.now + ms, repeat: true }; clock.timers.push(t); return t.id; },
        setTimeout(fn, ms) { const t = { id: ++clock.seq, fn: fn, ms: ms, next: clock.now + (ms || 0), repeat: false }; clock.timers.push(t); return t.id; },
        clearInterval(id) { clock.timers = clock.timers.filter(t => t.id !== id); },
        clearTimeout(id) { clock.timers = clock.timers.filter(t => t.id !== id); },
        JSON: JSON, Object: Object, String: String, Array: Array, Set: Set, Error: Error, console: console
    };
    win.window = win;
    win.top = o.iframe ? {} : win;
    if (o.settings) win.lampa_settings = o.settings;
    if (!o.noBinding) win.mguLampaBridge = payload => { sent.push(JSON.parse(payload)); };
    win.addEventListener = (type, fn) => { (win.listeners[type] = win.listeners[type] || []).push(fn); };
    win.listeners = {};
    const context = vm.createContext(win);
    function advance(ms) {
        const end = clock.now + ms;
        for (;;) {
            const due = clock.timers.filter(t => t.next <= end).sort((a, b) => a.next - b.next)[0];
            if (!due) break;
            clock.now = due.next;
            if (due.repeat) due.next += due.ms; else clock.timers = clock.timers.filter(t => t !== due);
            due.fn();
        }
        clock.now = end;
    }
    return {
        win: win, context: context, sent: sent, clock: clock, advance: advance,
        run(cfg) { vm.runInContext(Bootstrap.build(cfg), context); },
        types() { return sent.map(m => m.type); }
    };
}

// Minimal Lampa for the pure tests (same listener shape as utils/subscribe.js).
function subscribe() {
    const l = {};
    return { follow(type, fn) { type.split(',').forEach(n => { (l[n] = l[n] || []).push(fn); }); return this; },
        send(type, e) { (l[type] || []).slice().forEach(fn => fn.call(this, e || {})); return this; }, l: l };
}
function fakeLampa(state) {
    const s = state;
    return {
        Controller: { listener: subscribe(), enabled: () => ({ name: s.controller, controller: {} }), back() { s.backs++; } },
        Keypad: { listener: subscribe() },
        Activity: { all: () => new Array(s.depth) },
        Player: { listener: subscribe() }
    };
}

describe('lampa_bootstrap build() and config()', () => {
    it('produces a self-contained ES5 script that parses', () => {
        const src = Bootstrap.build();
        assert.ok(new vm.Script(src));
        assert.ok(!/=>|\bconst\b|\blet\b|`/.test(src.replace(/\/\/# sourceURL=.*$/, '')), 'page code must be ES5');
        assert.ok(src.indexOf('mguLampaBridge') > 0);
    });
    it('default config never seeds plugins and never blocks the plugin UI (DECISIONS #5)', () => {
        const c = Bootstrap.DEFAULT_CFG;
        for (const g of ['forced', 'defaults']) assert.ok(!('plugins' in c[g]), g + ' must not touch plugins');
        for (const k of ['plugins_use', 'plugins_store', 'iptv', 'read_only']) assert.ok(!(k in c.settings), k + ' must stay Lampa\'s default');
        assert.strictEqual(c.settings.torrents_use, false);
        assert.ok(!('parser_use' in c.forced), 'parser_use is a default, the user may enable it');
        assert.strictEqual(c.defaults.parser_use, 'false');
        assert.deepStrictEqual(c.forced, { navigation_type: 'controll', keyboard_type: 'lampa', player: 'inner', player_iptv: 'inner', player_torrent: 'inner', screensaver: 'false' });
    });
    it('config() refuses settings that would pre-register or block plugins', () => {
        assert.throws(() => Bootstrap.config({ forced: { plugins: '[]' } }), /plugins/);
        assert.throws(() => Bootstrap.config({ defaults: { plugins: '[{"url":"x"}]' } }), /plugins/);
        assert.throws(() => Bootstrap.config({ settings: { plugins_use: false } }), /plugin UI/);
        assert.throws(() => Bootstrap.config({ settings: { iptv: true } }), /plugin UI/);
        assert.throws(() => Bootstrap.config({ forced: { animation: false } }), /strings/);
        assert.throws(() => Bootstrap.config({ bootTimeoutMs: 5 }), /timeout/);
    });
    it('maps the head-unit locale to a Lampa language (German falls back to English)', () => {
        assert.strictEqual(Bootstrap.languageFor('ru-RU'), 'ru');
        assert.strictEqual(Bootstrap.languageFor('uk_UA'), 'uk');
        assert.strictEqual(Bootstrap.languageFor('en-GB'), 'en');
        assert.strictEqual(Bootstrap.languageFor('de-DE'), 'en');
        assert.strictEqual(Bootstrap.languageFor(''), 'en');
        const c = Bootstrap.config({ locale: 'ru-RU' });
        assert.strictEqual(c.defaults.language, 'ru');
        assert.strictEqual(c.defaults.tmdb_lang, 'ru');
        assert.strictEqual(Bootstrap.config({ locale: 'de-DE' }).defaults.language, 'en');
        assert.strictEqual(Bootstrap.DEFAULT_CFG.defaults.language, 'ru', 'DEFAULT_CFG is not mutated');
    });
    it('seeds Russian when the locale is unknown, so Lampa never stops at its language picker', () => {
        assert.strictEqual(Bootstrap.DEFAULT_CFG.defaults.language, 'ru');
        assert.strictEqual(Bootstrap.DEFAULT_CFG.defaults.tmdb_lang, 'ru');
        const p = makePage();
        p.run();
        assert.strictEqual(p.win.localStorage.data.language, 'ru');
        const q = makePage({ storage: { language: 'en' } });
        q.run();
        assert.strictEqual(q.win.localStorage.data.language, 'en', 'a chosen language is kept');
    });
    it('sites come from identity.json (home + mirror)', () => {
        assert.deepStrictEqual(Bootstrap.DEFAULT_CFG.sites, [{ host: 'lampa.mx', path: '/' }, { host: 'yumata.github.io', path: '/lampa/' }]);
    });
});

describe('lampa_bootstrap guards', () => {
    it('does nothing on another host', () => {
        const p = makePage({ host: 'example.com' });
        p.run();
        assert.strictEqual(p.win.lampa_settings, undefined);
        assert.deepStrictEqual(p.win.localStorage.data, {});
        assert.strictEqual(p.clock.timers.length, 0);
    });
    it('does nothing on the mirror host outside /lampa/', () => {
        const p = makePage({ host: 'yumata.github.io', path: '/other/' });
        p.run();
        assert.strictEqual(p.win.lampa_settings, undefined);
    });
    it('runs on the mirror under /lampa/ and on /lampa without slash', () => {
        for (const where of ['/lampa/', '/lampa/index.html', '/lampa']) {
            const p = makePage({ host: 'yumata.github.io', path: where });
            p.run();
            assert.strictEqual(p.win.lampa_settings.torrents_use, false, where);
        }
    });
    it('does nothing inside an iframe', () => {
        const p = makePage({ iframe: true });
        p.run();
        assert.strictEqual(p.win.lampa_settings, undefined);
        assert.deepStrictEqual(p.win.localStorage.data, {});
    });
    it('runs only once per document (new-document script + evaluate)', () => {
        const p = makePage();
        p.run(); p.run();
        assert.strictEqual(p.clock.timers.length, 1);
    });
});

describe('lampa_bootstrap settings and storage', () => {
    it('merges lampa_settings, our values win, others kept', () => {
        const p = makePage({ settings: { foo: 1, torrents_use: true } });
        p.run();
        assert.deepStrictEqual(p.win.lampa_settings, { foo: 1, torrents_use: false, lang_use: true, push_state: true });
    });
    it('forced keys are always written, defaults only when unset', () => {
        const p = makePage({ storage: { navigation_type: 'mouse', light_version: 'false', parser_use: 'true', language: 'uk' } });
        p.run(Bootstrap.config({ locale: 'ru-RU' }));
        const d = p.win.localStorage.data;
        assert.strictEqual(d.navigation_type, 'controll');
        assert.strictEqual(d.player, 'inner');
        assert.strictEqual(d.screensaver, 'false');
        assert.strictEqual(d.light_version, 'false', 'user choice kept');
        assert.strictEqual(d.parser_use, 'true', 'user may enable the parser');
        assert.strictEqual(d.language, 'uk', 'user language kept');
        assert.strictEqual(d.tmdb_lang, 'ru');
        assert.strictEqual(d.animation, 'false');
        assert.ok(!('plugins' in d));
    });
    it('reports storage-error when localStorage throws', () => {
        const p = makePage({ storageFails: true });
        p.run();
        assert.deepStrictEqual(p.types(), ['storage-error']);
    });
    it('survives a missing binding', () => {
        const p = makePage({ noBinding: true, storageFails: true });
        p.run();
        p.advance(30000);
        assert.deepStrictEqual(p.sent, []);
    });
});

describe('lampa_bootstrap boot watch', () => {
    it('reports boot-timeout once after bootTimeoutMs, then ready if Lampa still boots', () => {
        const p = makePage();
        p.run();
        p.advance(24000);
        assert.deepStrictEqual(p.sent, []);
        p.advance(1500);
        assert.deepStrictEqual(p.sent, [{ type: 'boot-timeout', noNetwork: false }]);
        p.advance(30000);
        assert.strictEqual(p.sent.length, 1);
        const s = { controller: 'content', depth: 1, backs: 0 };
        p.win.Lampa = fakeLampa(s); p.win.appready = true;
        p.advance(300);
        assert.deepStrictEqual(p.types(), ['boot-timeout', 'ready', 'controller']);
    });
    it('noNetwork is true when Lampa\'s .no-network block is visible', () => {
        const visible = { classList: classList([]) }, hidden = { classList: classList(['hide']) };
        let p = makePage({ selectors: { '.no-network': visible } });
        p.run(); p.advance(26000);
        assert.deepStrictEqual(p.sent, [{ type: 'boot-timeout', noNetwork: true }]);
        p = makePage({ selectors: { '.no-network': hidden } });
        p.run(); p.advance(26000);
        assert.deepStrictEqual(p.sent, [{ type: 'boot-timeout', noNetwork: false }]);
    });
    it('honours a configured boot timeout', () => {
        const p = makePage();
        p.run(Bootstrap.config({ bootTimeoutMs: 5000 }));
        p.advance(5250);
        assert.deepStrictEqual(p.types(), ['boot-timeout']);
    });
});

describe('lampa_bootstrap zoom (Lampa resizes its em base with innerWidth)', () => {
    function domPage(dpr, width) {
        const p = makePage();
        const nodes = {}, head = { children: [], appendChild(n) { this.children.push(n); n.parentNode = this; nodes[n.id] = n; }, removeChild(n) { this.children = this.children.filter(x => x !== n); delete nodes[n.id]; } };
        p.win.document.head = head;
        p.win.document.getElementById = id => nodes[id] || null;
        p.win.document.createElement = () => ({ id: '', textContent: '' });
        p.win.devicePixelRatio = dpr; p.win.innerWidth = width;
        p.win.Lampa = fakeLampa({ controller: 'content', depth: 1, backs: 0 }); p.win.appready = true;
        return { p: p, style: () => nodes['mgu-lampa-scale'] || null };
    }
    it('blocks the swipe-back gesture before Lampa boots (overscroll-behavior: none)', () => {
        const t = domPage(1, 1280);
        t.p.win.appready = false;
        t.p.run();
        const st = t.p.win.document.getElementById('mgu-lampa-noswipe');
        assert.ok(st, 'style present at document start');
        assert.strictEqual(st.textContent, 'html,body{overscroll-behavior:none!important;touch-action:none!important}');
    });
    it('cancels native panning on touchmove (non-passive capture listener), Lampa still gets the event', () => {
        const t = domPage(1, 1280);
        const seen = [];
        t.p.win.addEventListener = (type, fn, opts) => seen.push([type, fn, opts]);
        t.p.run();
        const tm = seen.filter(x => x[0] === 'touchmove');
        assert.strictEqual(tm.length, 1);
        assert.strictEqual(tm[0][2].passive, false);
        assert.strictEqual(tm[0][2].capture, true);
        let prevented = 0;
        tm[0][1]({ cancelable: true, preventDefault: () => prevented++ });
        tm[0][1]({ cancelable: false, preventDefault: () => prevented++ });
        assert.strictEqual(prevented, 1);
    });
    it('re-adds the guard style after the parser dropped it (DOMContentLoaded / Lampa boot)', () => {
        const t = domPage(1, 1280);
        const docListeners = {};
        t.p.win.document.addEventListener = (type, fn) => { (docListeners[type] = docListeners[type] || []).push(fn); };
        t.p.run();
        const st = t.p.win.document.getElementById('mgu-lampa-noswipe');
        st.parentNode.removeChild(st);
        assert.strictEqual(t.p.win.document.getElementById('mgu-lampa-noswipe'), null);
        docListeners.DOMContentLoaded.forEach(fn => fn());
        assert.ok(t.p.win.document.getElementById('mgu-lampa-noswipe'));
    });
    it('at 100 % nothing is overridden', () => {
        const t = domPage(1, 1280);
        t.p.run(); t.p.advance(250);
        assert.strictEqual(t.style(), null);
    });
    it('at 125 % the em base follows the physical width (1.25x larger UI), and follows resizes', () => {
        const t = domPage(1.25, 1024);
        t.p.run(); t.p.advance(250);
        const css = t.style().textContent;
        assert.ok(/body\.size--normal\{font-size:15\.21px!important\}/.test(css), css);
        assert.ok(/body\.size--small\{font-size:13\.69px!important\}/.test(css), css);
        assert.ok(/body\.size--bigger\{font-size:15\.97px!important\}/.test(css), css);
        t.p.win.devicePixelRatio = 1; t.p.win.innerWidth = 1280;
        t.p.win.listeners.resize.forEach(fn => fn());
        assert.strictEqual(t.style(), null, 'back at 100 %: Lampa\'s own size again');
    });
});

describe('lampa_bootstrap silent codec failures (no HEVC / AC-3 in the engine)', () => {
    function mediaPage() {
        const p = makePage();
        const doc = p.win.document, handlers = [];
        doc.addEventListener = (type, fn, capture) => { if (type === 'playing' && capture) handlers.push(fn); };
        p.win.Lampa = fakeLampa({ controller: 'content', depth: 1, backs: 0 }); p.win.appready = true;
        p.run(); p.advance(250);
        const play = v => handlers.forEach(fn => fn({ target: v }));
        return { p: p, play: play };
    }
    const video = o => Object.assign({ tagName: 'VIDEO', currentSrc: 'http://cdn/film.mkv', currentTime: 10, paused: false, ended: false, muted: false,
        duration: 5400, videoWidth: 1920, webkitDecodedFrameCount: 100, webkitAudioDecodedByteCount: 5000 }, o);
    const codec = p => p.sent.filter(m => m.type === 'codec');
    it('HEVC: playing, time advances, no picture -> codec video', () => {
        const t = mediaPage(), v = video({ videoWidth: 0, webkitDecodedFrameCount: 0 });
        t.play(v); v.currentTime = 15; t.p.advance(5000);
        assert.deepStrictEqual(codec(t.p), [{ type: 'codec', video: true, audio: false }]);
        t.play(v); t.p.advance(6000);
        assert.strictEqual(codec(t.p).length, 1, 'once per source');
    });
    it('AC-3: picture but no decoded sound in a film -> codec audio; a short silent clip or a muted one is not reported', () => {
        let t = mediaPage(), v = video({ webkitAudioDecodedByteCount: 0 });
        t.play(v); v.currentTime = 15; t.p.advance(5000);
        assert.deepStrictEqual(codec(t.p), [{ type: 'codec', video: false, audio: true }]);
        t = mediaPage(); v = video({ webkitAudioDecodedByteCount: 0, duration: 40 });
        t.play(v); v.currentTime = 15; t.p.advance(5000);
        t.play(video({ webkitAudioDecodedByteCount: 0, muted: true, currentSrc: 'http://cdn/b.mp4' }));
        assert.deepStrictEqual(codec(t.p), []);
    });
    it('a healthy file, a paused one or an <audio> element is not reported; a stalled one is checked again later', () => {
        const t = mediaPage(), ok = video({}), stalled = video({ currentSrc: 'http://cdn/s.mkv', videoWidth: 0, webkitDecodedFrameCount: 0 });
        t.play(ok); ok.currentTime = 15;
        t.play({ tagName: 'AUDIO', currentSrc: 'x', webkitAudioDecodedByteCount: 0 });
        t.play(stalled); t.p.advance(5000);
        assert.deepStrictEqual(codec(t.p), [], 'stalled: time did not advance');
        t.play(stalled); stalled.currentTime = 20; t.p.advance(5000);
        assert.deepStrictEqual(codec(t.p), [{ type: 'codec', video: true, audio: false }]);
    });
});

describe('lampa_bootstrap hook() with a fake Lampa', () => {
    function booted(state, opts) {
        const p = makePage(opts);
        const L = fakeLampa(state);
        p.win.Lampa = L; p.win.appready = true;
        p.run(); p.advance(250);
        return { p: p, L: L };
    }
    function keydown(L, code) {
        const ev = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
        L.Keypad.listener.send('keydown', { code: code, enabled: true, event: ev });
        return ev.defaultPrevented;
    }
    it('sends ready, the current controller and every change of the enabled controller', () => {
        const s = { controller: 'menu', depth: 1, backs: 0 }, b = booted(s);
        assert.deepStrictEqual(b.p.sent, [{ type: 'ready' }, { type: 'controller', name: 'menu' }]);
        s.controller = 'items_line'; b.L.Controller.listener.send('toggle', { name: 'items_line' });
        s.controller = 'x'.repeat(60); b.L.Controller.listener.send('toggle', { name: 'x'.repeat(60) });
        assert.deepStrictEqual(b.p.sent.slice(2), [{ type: 'controller', name: 'items_line' }, { type: 'controller', name: 'x'.repeat(40) }]);
        assert.strictEqual(b.p.clock.timers.length, 0, 'poll stopped');
    });
    it('reports the really enabled controller for nested toggles (content -> items_line), once', () => {
        // Lampa's Controller.toggle('content') calls content.toggle(), which toggles
        // 'items_line' and sends its event first; the outer 'content' event comes last.
        const s = { controller: 'menu', depth: 1, backs: 0 }, b = booted(s);
        s.controller = 'items_line';
        b.L.Controller.listener.send('toggle', { name: 'items_line' });
        b.L.Controller.listener.send('toggle', { name: 'content' });
        assert.deepStrictEqual(b.p.sent.slice(2), [{ type: 'controller', name: 'items_line' }]);
        s.controller = 'full_start';
        b.L.Controller.listener.send('toggle', { name: 'full_start' });
        b.L.Controller.listener.send('toggle', { name: 'content' });
        assert.deepStrictEqual(b.p.sent.slice(3), [{ type: 'controller', name: 'full_start' }]);
    });
    it('does not report an empty controller name before Lampa enabled one', () => {
        const s = { controller: '', depth: 1, backs: 0 }, b = booted(s);
        assert.deepStrictEqual(b.p.types(), ['ready']);
        s.controller = 'content'; b.L.Controller.listener.send('toggle', { name: 'content' });
        assert.deepStrictEqual(b.p.sent.slice(1), [{ type: 'controller', name: 'content' }]);
    });
    it('swallows Back only at the root and reports root-back', () => {
        const s = { controller: 'content', depth: 1, backs: 0 }, b = booted(s);
        assert.strictEqual(keydown(b.L, 27), true);
        assert.strictEqual(keydown(b.L, 8), true);
        assert.deepStrictEqual(b.p.types().slice(2), ['root-back', 'root-back']);
        for (const name of ['menu', 'head', 'items_line']) { s.controller = name; assert.strictEqual(keydown(b.L, 27), true, name); }
    });
    it('a page restored as the only activity (card, category) counts as root: no exit prompt', () => {
        const s = { controller: 'full_start', depth: 1, backs: 0 }, b = booted(s);
        assert.strictEqual(keydown(b.L, 27), true, 'restored card');
        for (const name of ['full_descr', 'category_full', 'items_line']) { s.controller = name; assert.strictEqual(keydown(b.L, 27), true, name); }
        assert.deepStrictEqual(b.p.types().filter(t => t === 'root-back').length, 4);
    });
    it('Lampa\'s overlays close themselves on Back, also at depth 1', () => {
        const s = { controller: 'select', depth: 1, backs: 0 }, b = booted(s);
        for (const name of ['select', 'modal', 'settings', 'settings_component', 'player', 'player_panel', 'search_results', 'keybord', 'explorer', 'iframe', 'youtube', 'ad_preroll', 'parental_controll', '']) {
            s.controller = name; assert.strictEqual(keydown(b.L, 27), false, name || 'empty');
        }
        assert.ok(b.p.types().indexOf('root-back') < 0);
    });
    it('lets Lampa handle Back away from the root', () => {
        const s = { controller: 'content', depth: 2, backs: 0 }, b = booted(s);
        assert.strictEqual(keydown(b.L, 27), false, 'activity depth 2');
        s.depth = 1; s.controller = 'settings_component';
        assert.strictEqual(keydown(b.L, 27), false, 'settings controller');
        s.controller = 'content';
        b.p.win.document.body.classList.add('selectbox--open');
        assert.strictEqual(keydown(b.L, 27), false, 'select open');
        b.p.win.document.body.classList.remove('selectbox--open');
        b.p.win.document.querySelector = sel => sel === '.player' ? {} : null;
        assert.strictEqual(keydown(b.L, 27), false, 'player open');
        b.p.win.document.querySelector = () => null;
        assert.strictEqual(keydown(b.L, 13), false, 'Enter untouched');
        assert.strictEqual(keydown(b.L, 37), false, 'arrows untouched');
        assert.deepStrictEqual(b.p.types().slice(2), []);
    });
    it('treats a throwing Lampa API as not-at-root', () => {
        const s = { controller: 'content', depth: 1, backs: 0 }, b = booted(s);
        b.L.Activity.all = () => { throw new Error('changed upstream'); };
        assert.strictEqual(keydown(b.L, 27), false);
    });
    it('forwards Player start/destroy', () => {
        const b = booted({ controller: 'content', depth: 1, backs: 0 });
        b.L.Player.listener.send('start', {});
        b.L.Player.listener.send('destroy', {});
        assert.deepStrictEqual(b.p.sent.slice(2), [{ type: 'player', state: 'start' }, { type: 'player', state: 'destroy' }]);
    });
    it('degrades when Lampa lacks Keypad/Player', () => {
        const p = makePage();
        p.win.Lampa = { Controller: { listener: subscribe(), enabled: () => ({ name: 'content' }) } };
        p.win.appready = true;
        p.run(); p.advance(250);
        assert.deepStrictEqual(p.types(), ['ready', 'controller']);
    });
});

// ---- real Lampa sources ----
function esmToVm(source) {
    return source
        .replace(/^import\s+(\w+)\s+from\s+'([^']+)'\s*;?\s*$/gm, 'var $1 = __import(\'$2\');')
        .replace(/^export default\s+/m, 'module.exports = ');
}
function loadModule(file, context, imports) {
    // Each module gets its own function scope, like an ES module would.
    const module = { exports: {} };
    const imp = name => { if (!(name in imports)) throw new Error('unexpected import ' + name); return imports[name]; };
    const wrapped = '(function (module, __import) {\n' + esmToVm(fs.readFileSync(path.join(LSRC, file), 'utf8')) + '\n})';
    vm.runInContext(wrapped, context, { filename: file })(module, imp);
    return module.exports;
}
// Extracts `Arrays.extend(window.lampa_settings,{ ... })` from app.js and
// returns the object literal source (braces balanced, strings/comments aware enough).
function lampaSettingsDefaults(app) {
    const start = app.indexOf('Arrays.extend(window.lampa_settings,{');
    if (start < 0) return null;
    let i = app.indexOf('{', start), depth = 0;
    for (let j = i; j < app.length; j++) {
        const c = app[j];
        if (c === '/' && app[j + 1] === '/') { j = app.indexOf('\n', j); continue; }
        if (c === '{') depth++;
        if (c === '}') { depth--; if (!depth) return app.slice(i, j + 1); }
    }
    return null;
}

(LSRC ? describe : describe.skip)('lampa_bootstrap against the real Lampa source (' + (LAMPA || 'set LAMPA_SRC') + ')', () => {
    const read = f => fs.readFileSync(path.join(LSRC, f), 'utf8');

    it('Keypad sends keydown before its defaultPrevented check and Back branch', () => {
        const k = read('core/keypad.js');
        const send = k.indexOf("listener.send('keydown',{code: keycode, enabled, event: e})");
        const prevented = k.indexOf('if(e.defaultPrevented) return');
        const back = k.indexOf('keycode == 27');
        assert.ok(send > 0 && prevented > send && back > prevented, 'keypad.js order changed');
    });
    it('Controller emits toggle {name}, enabled() returns {name}; Activity exports all()', () => {
        const c = read('core/controller.js');
        assert.ok(/listener\.send\('toggle',\{name: name\}\)/.test(c));
        assert.ok(/function enabled\(\)\{\s*return \{\s*name: active_name/.test(c));
        assert.ok(/'content', 'head', 'menu', 'items_line'/.test(c), 'content_controllers changed');
        const a = read('interaction/activity/activity.js');
        assert.ok(/function all\(\)\{\s*return activities/.test(a));
        assert.ok(/listener\.follow\('backward'/.test(a));
        for (const n of ['menu', 'head']) assert.ok(/back: \(\)=>\{\s*Activity\.backward\(\)/.test(read('interaction/' + (n === 'menu' ? 'menu/menu.js' : 'head/head.js'))), n + ' back');
    });
    it('app.js sets appready, exposes Controller/Keypad/Activity/Player, keeps plugins UI behind plugins_use', () => {
        const app = read('app.js');
        assert.ok(/window\.appready = true/.test(app));
        for (const n of ['Controller', 'Keypad', 'Activity', 'Player']) assert.ok(new RegExp('\\n\\s+' + n + ',').test(app), n);
        assert.ok(/if\(!window\.lampa_settings\.plugins_use\) comp\.find\('\[data-component="plugins"\]'\)\.remove\(\)/.test(read('interaction/settings/main.js')));
        const html = path.join(LAMPA, 'lampa', 'index.html');
        if (fs.existsSync(html)) assert.ok(/class="no-network hide"/.test(fs.readFileSync(html, 'utf8')));
    });
    it('the storage keys we seed exist in Lampa', () => {
        const all = ['interaction/settings/params.js', 'core/platform.js', 'interaction/player.js'].map(read).join('\n');
        for (const k of Object.keys(Bootstrap.DEFAULT_CFG.forced).concat(Object.keys(Bootstrap.DEFAULT_CFG.defaults))) {
            assert.ok(all.indexOf("'" + k + "'") >= 0 || all.indexOf('"' + k + '"') >= 0, k + ' not found in Lampa settings');
        }
        for (const lang of Bootstrap.LAMPA_LANGS) assert.ok(fs.existsSync(path.join(LSRC, 'lang', lang + '.js')), lang);
    });
    it('real Arrays.extend keeps our lampa_settings and Lampa\'s plugin defaults', () => {
        const p = makePage();
        p.run();
        const ctx = vm.createContext({});
        const Arrays = loadModule('utils/arrays.js', ctx, {});
        const literal = lampaSettingsDefaults(read('app.js'));
        assert.ok(literal, 'lampa_settings defaults not found');
        const defaults = vm.runInNewContext('(' + literal + ')', {
            torrents_use: true, localStorage: { getItem: () => null }, window: { localStorage: { getItem: () => null } }, navigator: { userAgent: '' }
        });
        const settings = JSON.parse(JSON.stringify(p.win.lampa_settings));
        Arrays.extend(settings, defaults);
        assert.strictEqual(settings.torrents_use, false);
        assert.strictEqual(settings.plugins_use, true);
        assert.strictEqual(settings.plugins_store, true);
        assert.strictEqual(settings.lang_use, true);
    });
    it('real Keypad + Subscribe: Escape at the root is swallowed, elsewhere Lampa goes back', () => {
        const p = makePage();
        const state = { controller: 'content', depth: 1 }, calls = [];
        const Subscribe = loadModule('utils/subscribe.js', p.context, {});
        const Controller = {
            listener: Subscribe(),
            enabled: () => ({ name: state.controller }),
            back: () => calls.push('back'), move: d => calls.push(d), trigger: t => calls.push(t),
            toggle: n => calls.push('toggle:' + n), long: () => calls.push('long'), enter: () => calls.push('enter')
        };
        const Keypad = loadModule('core/keypad.js', p.context, {
            '../utils/subscribe': Subscribe, './controller': Controller,
            './orsay': { exit() {}, isNewWidget: () => false }, './sound': { play() {} }
        });
        Keypad.init(); Keypad.enable();
        p.win.Lampa = { Controller: Controller, Keypad: Keypad, Activity: { all: () => new Array(state.depth) }, Player: { listener: Subscribe() } };
        p.win.appready = true;
        p.run(); p.advance(250);
        assert.deepStrictEqual(p.types(), ['ready', 'controller']);
        const press = code => {
            p.advance(200); // beyond Lampa's 100 ms anti-repeat
            const ev = { keyCode: code, which: code, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
            (p.win.listeners.keydown || []).forEach(fn => fn(ev));
            (p.win.listeners.keyup || []).forEach(fn => fn(ev));
            return ev.defaultPrevented;
        };
        assert.strictEqual(press(27), true);
        assert.deepStrictEqual(calls, [], 'Controller.back must not run at the root');
        assert.deepStrictEqual(p.types().slice(2), ['root-back']);
        state.depth = 2;
        press(27);
        assert.deepStrictEqual(calls, ['back']);
        press(40);
        press(13);
        assert.deepStrictEqual(calls, ['back', 'down', 'enter'], 'arrows and Enter still reach Lampa');
        assert.deepStrictEqual(p.types().slice(2), ['root-back']);
        state.controller = 'full_start';
        Controller.listener.send('toggle', { name: 'full_start' });
        assert.deepStrictEqual(p.sent[p.sent.length - 1], { type: 'controller', name: 'full_start' });
    });
});
