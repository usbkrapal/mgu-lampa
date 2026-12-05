'use strict';
// Builds the page-side bootstrap that the backend installs in every tab with
// Page.addScriptToEvaluateOnNewDocument (ARCHITECTURE §4.4). It runs before
// Lampa's app.min.js, so window.lampa_settings and the localStorage seeds
// take effect on the first boot.
//
// Compliance (DECISIONS #5): the bootstrap never writes `plugins`, never
// registers a source, parser or plugin, and never hides Lampa's own plugin
// settings (lampa_settings.plugins_use / plugins_store stay Lampa's defaults).
// config() refuses settings that would break this.
//
// The page code below is plain ES5: it is serialised with toString() and
// runs inside Chromium, never in Node.

let SITES;
try { SITES = require('./lampa_identity').sites().map(s => ({ host: s.host, path: s.path })); }
catch (e) { SITES = [{ host: 'lampa.mx', path: '/' }, { host: 'yumata.github.io', path: '/lampa/' }]; }

// Languages Lampa ships a translation for (lampa-source/src/lang/*.js).
// German head units fall back to English (no de.js upstream).
const LAMPA_LANGS = ['ru', 'uk', 'be', 'en', 'es', 'fr', 'pl', 'pt', 'ro', 'cs', 'bg', 'lt', 'he', 'zh'];

// Values are strings exactly as Lampa.Storage writes them.
const DEFAULT_CFG = {
    binding: 'mguLampaBridge',
    sites: SITES,
    bootTimeoutMs: 25000,
    pollMs: 250,
    // Keypad codes Lampa treats as Back that we may get from the backend:
    // 27 Escape (long press), 8 Backspace.
    backCodes: [27, 8],
    // At activity depth 1 Lampa's Back ends in Activity.backward(), which opens
    // its exit prompt. That holds for the main screen ('content', 'menu', 'head',
    // 'items_line') and also for a page restored as the only activity (a card
    // from ?card=..., 'full_start'/'full_descr', or a category with start_page
    // "last"). So at depth 1 every controller counts as root except Lampa's
    // overlays, which close themselves on Back. Names: lampa-source
    // Controller.add(...); an entry ending in '*' matches a prefix.
    overlayControllers: ['select', 'modal', 'settings*', 'player*', 'search*', 'keybord', 'keyboard', 'iframe', 'youtube',
        'loading', 'language', 'parental_controll', 'console', 'developer', 'explorer', 'speedtest', 'extensions', 'ad_*', 'torrents*'],
    rootBlockClasses: ['selectbox--open', 'settings--open', 'search--open'],
    // Silent codec failures (mgu-browser-engine has no HEVC and no AC-3/E-AC-3 decoder:
    // such a file plays without picture or without sound and fires no error). A <video>
    // that has really advanced this long is checked once per source; the sound check
    // only covers long media (films), so short silent clips are not reported.
    codecCheckMs: 5000,
    codecAudioMinDuration: 300,
    // Lampa's interface_size factors (core/layer.js size()), for the zoom override.
    interfaceSizes: { small: 0.9, normal: 1, bigger: 1.05 },
    rootBlockSelectors: ['.modal', '.player'],
    // Merged into window.lampa_settings before app.min.js (our values win).
    settings: { torrents_use: false, lang_use: true, push_state: true },
    // Written on every boot.
    forced: {
        navigation_type: 'controll', keyboard_type: 'lampa',
        player: 'inner', player_iptv: 'inner', player_torrent: 'inner',
        screensaver: 'false'
    },
    // Written only when the key is unset, so the user's own choices in
    // Lampa's settings survive (including enabling the parser).
    defaults: {
        interface_size: 'normal', light_version: 'true', animation: 'false', advanced_animation: 'false',
        background_type: 'simple', poster_size: 'w300', player_timecode: 'continue', parser_use: 'false',
        // Fallback when the head-unit locale is unknown (setLocale failed):
        // without a language Lampa opens its language picker and never boots.
        // Russian is the primary language (DECISIONS #4); config(locale) overrides.
        language: 'ru', tmdb_lang: 'ru'
    }
};

const FORBIDDEN_STORAGE = ['plugins'];
const FORBIDDEN_SETTINGS = { plugins_use: false, plugins_store: false, iptv: true, read_only: true };

function languageFor(locale) {
    const code = String(locale || '').toLowerCase().split(/[-_]/)[0];
    return LAMPA_LANGS.indexOf(code) >= 0 ? code : 'en';
}

function copy(value) { return JSON.parse(JSON.stringify(value)); }

// Returns a new config: DEFAULT_CFG (or base) with `overrides` merged in.
// overrides: {locale?, settings?, forced?, defaults?, bootTimeoutMs?, sites?}
function config(overrides, base) {
    const cfg = copy(base || DEFAULT_CFG), o = overrides || {};
    for (const group of ['settings', 'forced', 'defaults']) {
        const extra = o[group];
        if (extra === undefined) continue;
        if (!extra || typeof extra !== 'object' || Array.isArray(extra)) throw new Error('Invalid Lampa ' + group);
        for (const key of Object.keys(extra)) cfg[group][key] = extra[key];
    }
    if (o.locale !== undefined) {
        const lang = languageFor(o.locale);
        cfg.defaults.language = lang;
        cfg.defaults.tmdb_lang = lang;
    }
    if (o.bootTimeoutMs !== undefined) {
        if (!Number.isInteger(o.bootTimeoutMs) || o.bootTimeoutMs < 1000 || o.bootTimeoutMs > 600000) throw new Error('Invalid Lampa boot timeout');
        cfg.bootTimeoutMs = o.bootTimeoutMs;
    }
    if (o.sites !== undefined) cfg.sites = copy(o.sites);
    validate(cfg);
    return cfg;
}

function validate(cfg) {
    for (const group of ['forced', 'defaults']) {
        for (const key of Object.keys(cfg[group])) {
            if (FORBIDDEN_STORAGE.indexOf(key) >= 0) throw new Error('Lampa ' + key + ' must not be seeded');
            if (typeof cfg[group][key] !== 'string') throw new Error('Lampa storage values must be strings: ' + key);
        }
    }
    for (const key of Object.keys(cfg.settings)) {
        const v = cfg.settings[key];
        if (v !== null && typeof v === 'object') throw new Error('Lampa settings must be flat: ' + key);
        if (Object.prototype.hasOwnProperty.call(FORBIDDEN_SETTINGS, key) && FORBIDDEN_SETTINGS[key] === v) throw new Error('Lampa setting ' + key + ' would block the plugin UI');
    }
    if (!Array.isArray(cfg.sites) || !cfg.sites.length || cfg.sites.some(s => !s || typeof s.host !== 'string' || typeof s.path !== 'string' || s.path.charAt(0) !== '/')) throw new Error('Invalid Lampa sites');
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(cfg.binding)) throw new Error('Invalid binding name');
}

/* eslint-disable */
// ---- page code (ES5) ----
function lampaBootstrap(CFG) {
    var w = window, d = w.document;
    try { if (w.top !== w) return; } catch (e) { return; }
    var host = String(w.location.hostname || '').toLowerCase(), where = String(w.location.pathname || '/'), i, site, ours = false;
    for (i = 0; i < CFG.sites.length; i++) {
        site = CFG.sites[i];
        if (host === site.host && (where.indexOf(site.path) === 0 || where + '/' === site.path)) ours = true;
    }
    if (!ours || w.__mguLampaBootstrap) return;
    try { Object.defineProperty(w, '__mguLampaBootstrap', { value: true }); } catch (e) { w.__mguLampaBootstrap = true; }
    var binding = w[CFG.binding];
    function send(m) {
        try {
            var f = typeof binding === 'function' ? binding : w[CFG.binding];
            if (typeof f === 'function') f(JSON.stringify(m));
        } catch (e) {}
    }
    function own(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
    var k, s = w.lampa_settings;
    if (!s || typeof s !== 'object') s = {};
    for (k in CFG.settings) if (own(CFG.settings, k)) s[k] = CFG.settings[k];
    w.lampa_settings = s;
    try {
        var ls = w.localStorage;
        for (k in CFG.forced) if (own(CFG.forced, k)) ls.setItem(k, CFG.forced[k]);
        for (k in CFG.defaults) if (own(CFG.defaults, k) && ls.getItem(k) === null) ls.setItem(k, CFG.defaults[k]);
    } catch (e) { send({ type: 'storage-error' }); }

    // Touch drags are real touch events, and Lampa (TV layout) moves its rows itself
    // on touchmove. Chromium must not pan natively as well: an overscroll at a row's
    // start became its swipe-back gesture (history back -> Lampa's exit dialog under
    // the finger -> about:blank). preventDefault() on touchmove stops native panning
    // and overscroll; Lampa's own touch handlers still get every event. The style is
    // a second guard; the parser drops nodes added before <html>, so it is re-added
    // when the document is ready and when Lampa has booted.
    try { w.addEventListener('touchmove', function (e) { if (e && e.cancelable) e.preventDefault(); }, { passive: false, capture: true }); } catch (e) {}
    function noSwipe() {
        try {
            if (d.getElementById('mgu-lampa-noswipe')) return;
            var nob = d.createElement('style');
            nob.id = 'mgu-lampa-noswipe';
            nob.textContent = 'html,body{overscroll-behavior:none!important;touch-action:none!important}';
            (d.head || d.documentElement).appendChild(nob);
        } catch (e) {}
    }
    noSwipe();
    try { d.addEventListener('DOMContentLoaded', noSwipe); } catch (e) {}

    var started = Date.now(), hooked = false, timedOut = false;
    var poll = setInterval(function () {
        var L = w.Lampa;
        if (w.appready && L && L.Controller && L.Controller.listener) { clearInterval(poll); hook(L); return; }
        if (!timedOut && Date.now() - started >= CFG.bootTimeoutMs) {
            // Keep polling: a slow network may still finish booting.
            timedOut = true;
            var nn = null;
            try { nn = d.querySelector('.no-network'); } catch (e) {}
            send({ type: 'boot-timeout', noNetwork: !!(nn && !(nn.classList && nn.classList.contains('hide'))) });
        }
    }, CFG.pollMs);

    function controllerName(L) {
        try { var c = L.Controller.enabled(); return String(c && c.name || '').slice(0, 40); } catch (e) { return ''; }
    }
    function overlay(name) {
        for (var j = 0; j < CFG.overlayControllers.length; j++) {
            var o = CFG.overlayControllers[j];
            if (o.charAt(o.length - 1) === '*' ? name.indexOf(o.slice(0, -1)) === 0 : name === o) return true;
        }
        return false;
    }
    function atRoot(L) {
        try {
            if (L.Activity.all().length > 1) return false;
            var name = controllerName(L);
            if (!name || overlay(name)) return false;
            var j, body = d.body;
            for (j = 0; j < CFG.rootBlockClasses.length; j++) if (body && body.classList.contains(CFG.rootBlockClasses[j])) return false;
            for (j = 0; j < CFG.rootBlockSelectors.length; j++) if (d.querySelector(CFG.rootBlockSelectors[j])) return false;
            return true;
        } catch (e) { return false; }
    }
    // Lampa sizes its UI in em and sets body font-size = innerWidth / 84.17 (core/layer.js),
    // so the native browser zoom (innerWidth shrinks by the zoom factor) cancels out. With a
    // zoom (devicePixelRatio > 1) this sizes the font from the physical width instead, which
    // makes the whole UI larger by the zoom factor. At 100 % nothing is overridden.
    function scale() {
        try {
            var r = w.devicePixelRatio || 1, st = d.getElementById('mgu-lampa-scale'), css = '', k2;
            if (r < 1.01) { if (st && st.parentNode) st.parentNode.removeChild(st); return; }
            if (!st) { st = d.createElement('style'); st.id = 'mgu-lampa-scale'; (d.head || d.documentElement).appendChild(st); }
            var base = w.innerWidth * r / 84.17;
            for (k2 in CFG.interfaceSizes) if (own(CFG.interfaceSizes, k2)) css += 'body.size--' + k2 + '{font-size:' + Math.max(base * CFG.interfaceSizes[k2], 10.6).toFixed(2) + 'px!important}';
            st.textContent = css;
        } catch (e) {}
    }
    function watchCodecs() {
        try {
            d.addEventListener('playing', function (ev) {
                var v = ev && ev.target;
                if (!v || v.tagName !== 'VIDEO') return;
                var src = String(v.currentSrc || v.src || ''), t0 = v.currentTime;
                if (v.__mguCodecSrc === src) return;
                v.__mguCodecSrc = src;
                setTimeout(function () {
                    try {
                        if (String(v.currentSrc || v.src || '') !== src) return;
                        // not played long enough (paused, seeking, stalled): try again on the next 'playing'
                        if (v.paused || v.ended || !(v.currentTime - t0 >= 2)) { v.__mguCodecSrc = null; return; }
                        var noVideo = !v.videoWidth && !(v.webkitDecodedFrameCount > 0);
                        var noAudio = !v.muted && v.webkitAudioDecodedByteCount === 0 && !(v.duration < CFG.codecAudioMinDuration);
                        if (noVideo || noAudio) send({ type: 'codec', video: noVideo, audio: noAudio });
                    } catch (e) {}
                }, CFG.codecCheckMs);
            }, true);
        } catch (e) {}
    }
    function hook(L) {
        if (hooked) return;
        hooked = true;
        send({ type: 'ready' });
        // Controller.toggle(name) runs the new controller's toggle() - which may
        // toggle a nested controller ('content' -> 'items_line') - before it sends
        // its own event, so the outermost event carries a stale name. Report the
        // controller that is really enabled, once per change.
        var lastController = null;
        function reportController() {
            var name = controllerName(L);
            if (!name || name === lastController) return;
            lastController = name;
            send({ type: 'controller', name: name });
        }
        try { L.Controller.listener.follow('toggle', reportController); } catch (e) {}
        reportController();
        noSwipe();
        watchCodecs();
        scale();
        try { w.addEventListener('resize', scale); } catch (e) {}
        // Lampa's Keypad sends 'keydown' before it checks defaultPrevented
        // and before its Back branch, so preventDefault() here swallows Back.
        try {
            L.Keypad.listener.follow('keydown', function (e) {
                if (!e || CFG.backCodes.indexOf(e.code) < 0 || !atRoot(L)) return;
                try { e.event.preventDefault(); } catch (x) {}
                send({ type: 'root-back' });
            });
        } catch (e) {}
        try {
            if (L.Player && L.Player.listener) {
                L.Player.listener.follow('start', function () { send({ type: 'player', state: 'start' }); });
                L.Player.listener.follow('destroy', function () { send({ type: 'player', state: 'destroy' }); });
            }
        } catch (e) {}
    }
}
// ---- end of page code ----
/* eslint-enable */

function literal(value) {
    return JSON.stringify(value).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029').replace(/</g, '\\u003c');
}

// build(cfg) -> JavaScript source string for the page.
function build(cfg) {
    const c = cfg || DEFAULT_CFG;
    validate(c);
    return '(' + lampaBootstrap.toString() + ')(' + literal(c) + ');\n//# sourceURL=mgu-lampa-bootstrap.js';
}

module.exports = { build: build, config: config, languageFor: languageFor, DEFAULT_CFG: DEFAULT_CFG, LAMPA_LANGS: LAMPA_LANGS };
