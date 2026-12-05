'use strict';
// lampa_app.js - the Lampa app orchestrator (ARCHITECTURE §3, DECISIONS #3, #6, #8, #9, #11).
// apps/lampa/lampa_frontend.js installs the native image bridge, loads the kit and calls
// start(ctx, deps); everything else lives here so it can be tested with a fake ctx.
//
//   const app = start(ctx, {setImage, markDirty, setControllerHandler, shutdown, Client?, readStatus?, Parked?})
//   app.mode()  app.state()  app.input(ccuSample)  app.draw()  app.go(mode)  app.close()
//
// Modes: boot -> home | lampa (store.startMode, offline -> home); home, wifi, password,
// settings (shell screens, controller moves the focus ring); lampa (the page image 700 with
// the status overlay; controller -> real keys through key_queue.js).
// Chromium runs only while MAIN is visible and focused (visibility_gate.js + the client's
// 300 ms heartbeat); coming back restarts it with start(server, {restore:true}).
// Structure and the vehicle-audio call pattern follow mgu-browser
// apps/mgu_browser/chromium_frontend.js (MIT, Copyright (c) 2026 Leon Pllana and
// contributors; see THIRD_PARTY_NOTICES.md).

const Gate = require('./visibility_gate');
const LampaClient = require('./lampa_client');
const serviceStatus = require('./service_status');
const VehicleAudio = require('./browser_vehicle_audio');
const Rotary = require('./rotary');
const axis = require('./axis');
const KeyQueue = require('./key_queue');
const TouchBridge = require('./touch_bridge');
const ParkedWatch = require('./parked');
const DG = require('./drive_gate');
const statusModel = require('./status_model');
const wifiModel = require('./wifi_model');
const LampaStore = require('./lampa_store');
const L = require('./lampa_locale');
const T = require('./shell_theme');
const W = require('./shell_widgets');
const home = require('./shell_home');
const wifiScreen = require('./shell_wifi');
const password = require('./shell_password');
const settings = require('./shell_settings');
const overlay = require('./shell_overlay');

let identity;
try { identity = require('./identity.json'); } catch (e) { identity = require('../shared/identity.json'); }

const PAGE_W = 1600, PAGE_H = 520, IMAGE = 700;
const VIEW_W = 1280;
const BOOT_MAX_MS = 2500, LAUNCH_RETRY_MS = 3000, SVC_POLL_MS = 1000;

// Strings only the orchestrator needs (audio state, notes). ru first, en/de fallback.
L.merge({
    'app.audio.connected': { ru: 'Звук через динамики автомобиля', en: 'Sound through the car speakers', de: 'Ton über die Fahrzeuglautsprecher' },
    'app.audio.connecting': { ru: 'Подключение звука…', en: 'Connecting sound…', de: 'Ton wird verbunden…' },
    'app.audio.busy': { ru: 'Источник звука занят', en: 'Audio source busy', de: 'Audioquelle belegt' },
    'app.audio.interrupted': { ru: 'Звук прерван — запустите видео снова', en: 'Sound interrupted — start the video again', de: 'Ton unterbrochen — Video neu starten' },
    'app.audio.notReady': { ru: 'Аудиовыход автомобиля не готов', en: 'Car audio output not ready', de: 'Fahrzeug-Audioausgang nicht bereit' },
    'app.audio.ready': { ru: 'Готов; включится при воспроизведении (не проверено)', en: 'Ready; starts with playback (unverified)', de: 'Bereit; startet bei Wiedergabe (unbestätigt)' },
    'app.audio.default': { ru: 'Аудиовыход Chromium по умолчанию (не проверено)', en: 'Chromium default output (unverified)', de: 'Chromium-Standardausgabe (unbestätigt)' },
    'app.audio.none': { ru: 'Нет данных о звуке', en: 'No audio information', de: 'Keine Audioinformation' },
    'app.audio.tested': { ru: 'Тестовый сигнал отправлен — слышно ли его?', en: 'Test tone sent — can you hear it?', de: 'Testton gesendet — ist er hörbar?' },
    'app.lampa.ready': { ru: 'Готова · {controller}', en: 'Ready · {controller}', de: 'Bereit · {controller}' },
    'app.lampa.loading': { ru: 'Загружается', en: 'Loading', de: 'Lädt' },
    'app.lampa.stopped': { ru: 'Не запущена', en: 'Not running', de: 'Nicht gestartet' },
    'app.lampa.timeout': { ru: 'Сервер не отвечает', en: 'Server does not answer', de: 'Server antwortet nicht' },
    'app.note.error': { ru: 'Ошибка: {error}', en: 'Error: {error}', de: 'Fehler: {error}' },
    'app.note.forgotten': { ru: 'Сеть забыта', en: 'Network forgotten', de: 'Netzwerk entfernt' },
    'app.note.forgetHint': { ru: 'Забыть сеть можно в MGU Store, раздел Wi-Fi', en: 'Forget networks in MGU Store, section Wi-Fi', de: 'Netzwerke im MGU Store, Bereich WLAN, entfernen' },
    'app.note.connected': { ru: 'Подключено: {ssid}', en: 'Connected: {ssid}', de: 'Verbunden: {ssid}' },
    'app.note.reset': { ru: 'Данные Lampa удалены', en: 'Lampa data deleted', de: 'Lampa-Daten gelöscht' },
    'app.note.failed': { ru: 'Не получилось (см. «О приложении»)', en: 'That did not work (see About)', de: 'Hat nicht geklappt (siehe Info)' },
    'app.note.codecVideo': { ru: 'Видео HEVC не поддерживается: выберите другой источник', en: 'HEVC video is not supported: choose another source', de: 'HEVC-Video nicht unterstützt: andere Quelle wählen' },
    'app.note.codecAudio': { ru: 'Звук AC-3/Dolby не поддерживается: выберите другую озвучку', en: 'AC-3/Dolby audio is not supported: choose another track', de: 'AC-3/Dolby-Ton nicht unterstützt: andere Tonspur wählen' },
    'app.note.startFailed': { ru: 'Lampa не запускается, пробую снова…', en: 'Lampa does not start, trying again…', de: 'Lampa startet nicht, neuer Versuch…' },
    'app.uplink.online': { ru: 'В сети · {ssid}', en: 'Online · {ssid}', de: 'Online · {ssid}' },
    'app.uplink.onlineNoSsid': { ru: 'В сети', en: 'Online', de: 'Online' },
    'app.uplink.searching': { ru: 'Поиск сети…', en: 'Looking for a network…', de: 'Netzsuche…' },
    'app.uplink.down': { ru: 'Нет подключения', en: 'Not connected', de: 'Nicht verbunden' },
    'app.service.running': { ru: 'Работает · pid {pid}', en: 'Running · pid {pid}', de: 'Läuft · PID {pid}' },
    'app.service.runningNoPid': { ru: 'Работает', en: 'Running', de: 'Läuft' },
    'app.service.state.starting': { ru: 'Запускается', en: 'Starting', de: 'Startet' },
    'app.service.state.failed': { ru: 'Ошибка запуска', en: 'Failed to start', de: 'Start fehlgeschlagen' },
    'app.service.state.waiting_for_app': { ru: 'Ждёт перезагрузки ГУ', en: 'Waiting for a head-unit restart', de: 'Wartet auf Neustart der Head Unit' },
    'app.service.state.missing': { ru: 'Не установлен', en: 'Not installed', de: 'Nicht installiert' }
});

function siteOf(url) {
    const m = /^(https?):\/\/([^/?#]+)(\/[^?#]*)?/i.exec(String(url || ''));
    return m ? { origin: m[1].toLowerCase() + '://' + m[2].toLowerCase(), host: m[2].toLowerCase(), path: m[3] || '/' } : null;
}
const SITES = [identity.home, identity.mirror].map(siteOf).filter(Boolean);
// true: a Lampa page (home or mirror); false: another site; null: nothing to judge (blank).
function sameSite(s, t) {
    return (s.host === t.host || s.host === 'www.' + t.host) && s.origin.split(':')[0] === t.origin.split(':')[0] && s.path.indexOf(t.path) === 0;
}
function onSite(url) {
    const u = String(url || '');
    if (!u || /^about:/i.test(u)) return null;
    const s = siteOf(u);
    if (!s) return false;
    return SITES.some(t => sameSite(s, t));
}
// true when url is a page of this one server (lampa.mx or the mirror), not just any Lampa site
function onServer(url, server) {
    const s = siteOf(url), t = siteOf(server);
    return !!(s && t && sameSite(s, t));
}

function clock(ms) {
    const s = Math.floor(ms / 1000), p = n => (n < 10 ? '0' : '') + n;
    return p(Math.floor(s / 3600)) + ':' + p(Math.floor(s / 60) % 60) + ':' + p(s % 60);
}

function start(ctx, deps) {
    deps = deps || {};
    const ui = ctx.ui, log = ctx.log || { info() {}, warn() {}, error() {} };
    const now = typeof deps.now === 'function' ? deps.now : Date.now;
    const setImage = deps.setImage || (() => {});
    const markDirty = deps.markDirty || (() => {});
    const readStatus = deps.readStatus || (() => serviceStatus.read());
    const Client = deps.Client || LampaClient;
    const t0 = now();

    const store = new LampaStore(ctx.dataDir || '.', { log: log });
    store.load();
    const gate = new Gate();
    const client = new Client({ gate: gate, explain: () => serviceStatus.explain() });
    const parked = (deps.Parked || ParkedWatch).watch(ctx, log);
    const driveGate = new DG.DriveGate({ now: now });
    const rotary = new Rotary(null, { now: now });
    const flow = new wifiModel.WifiFlow({ now: now });

    let lang = L.fromVehicle(ctx.app), vehicleLocale = rawLocale();
    let mode = 'boot', closing = false, wasVisible = false, starting = false, launchAfter = 0;
    let frame = null, resized = '', resizeRetry = 0, currentURL = '';
    let svc = null, svcAt = 0, serviceReady = false, caps = null, capsBusy = false, capsRetry = 0, engineProduct = '';
    let wifi = null, wifiAt = 0, scanAt = 0, wifiBusy = false, probe = null, checking = false, wifiPage = 0;
    let lampa = { ready: false, bootTimeout: false, noNetwork: false, offsite: false, controller: '', player: false };
    let media = {}, fault = null, serverNow = store.get('server'), sessionServer = null;
    let status = statusModel.evaluate({}), drive = DG.decide({}), lastOverlay = null, lastFocusMode = null;
    let pwView = null, settingsView = settings.create(), targets = [];
    let note = null, noteUntil = 0, langAt = 0, autoFocus = null;
    let vehicleAudioStatus = { reason: 'idle' }, audioInfo = null, audioWanted = false, audioSync = null, audioRetry = 0, audioTesting = false;
    const closedTabs = {};

    const keys = new KeyQueue(name => client.key(name), { max: 16, onError: (e, key) => log.warn('key ' + key + ': ' + e.message) });
    client.on('cancel', () => keys.cancel());

    // The backend accepts BCP 47 only ('ru-RU'); the car may say 'ru_RU'.
    function bcp47(v) {
        const s = String(v == null ? '' : v).trim().replace(/_/g, '-').slice(0, 16);
        return /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(s) ? s : '';
    }
    function rawLocale() {
        let v = '';
        try { v = bcp47(ctx.app && ctx.app.currentVehicleUnits && ctx.app.currentVehicleUnits.getLanguage()); } catch (e) { /* none */ }
        return v || bcp47(process.env.MGU_EMULATOR_LOCALE) || ({ ru: 'ru-RU', en: 'en-GB', de: 'de-DE' }[lang] || 'ru-RU');
    }
    const show = (key, args, ms) => { note = { key: key, args: args || null }; noteUntil = now() + (ms || 3500); };
    // Backend texts are German/English: the raw text goes to the log and to About
    // (Diagnostics -> last error); the toast stays in the UI language.
    let lastFailure = '';
    const quiet = msg => !msg || msg === 'not in foreground' || msg === 'audio-not-visible';
    const fail = e => {
        const msg = String(e && e.message || e || '');
        if (quiet(msg)) return;
        lastFailure = msg.slice(0, 160);
        log.warn(msg.slice(0, 300));
        show(L.has(msg) ? msg : 'app.note.failed');
    };
    const safe = task => Promise.resolve().then(task).catch(fail);

    /* ---------------- focus ---------------- */
    function focusKey() { const d = ctx.display, k = d && d.focusKey; return k && String(k).indexOf('tgt:') === 0 ? String(k).slice(4) : ''; }
    function setFocus(key, repaint) {
        const d = ctx.display;
        if (!d) return;
        d.focusKey = key ? 'tgt:' + key : null;
        if (repaint && d._repaint) d._repaint();
    }
    function focusStep(delta) {
        if (!targets.length) return;
        const i = targets.findIndex(t => t.key === focusKey());
        const n = targets.length, next = i < 0 ? (delta < 0 ? n - 1 : 0) : ((i + delta) % n + n) % n;
        setFocus(targets[next].key, true);
    }
    function tiltFocus(dir) {
        const d = ctx.display, D = { up: 'N', down: 'S', left: 'W', right: 'E' }[dir];
        const to = d && d._toward && d._toward(D, 0);
        if (to && to.tgt && d._focus) { d._focus(to); if (d._repaint) d._repaint(); }
        else focusStep(dir === 'up' || dir === 'left' ? -1 : 1);
    }
    function pressFocus() {
        const t = targets.find(x => x.key === focusKey());
        if (t && typeof t.run === 'function') safe(() => t.run());
    }

    /* ---------------- modes ---------------- */
    function go(next) {
        const prev = mode;
        if (prev === next) return;
        mode = next;
        keys.cancel();
        lastOverlay = null;
        log.info('mode ' + prev + ' -> ' + next);
        if (prev === 'lampa' && media.playing === true && client.child) pauseMedia('leave');
        if (prev === 'password' && pwView) { password.clear(pwView); pwView = null; }
        autoFocus = null;
        // back from a card's screen: the ring stays on that card
        if (next === 'home') setFocus(prev === 'wifi' || prev === 'password' ? home.KEYS.wifi : prev === 'settings' ? home.KEYS.settings : (autoFocus = home.focusFor(status)));
        else if (next === 'wifi') { setFocus(null); openWifi(); }
        else if (next === 'password') setFocus(autoFocus = password.initialFocus);
        else if (next === 'settings') { settingsView = settings.create(); setFocus(autoFocus = settings.initialFocus); }
        else if (next === 'lampa') { setFocus(null); launchAfter = 0; launch(); }
        else setFocus(null);
    }
    function back() {
        if (mode === 'password') { flow.cancel(); go('wifi'); return; }
        if (mode === 'wifi') { go('home'); return; }
        if (mode === 'settings') { if (settings.back(settingsView)) setFocus(settings.focusFor(settingsView), true); else go('home'); return; }
        if (mode === 'home') { if (client.child) go('lampa'); return; }
        if (mode === 'lampa') {
            const o = status.overlay;
            if (o && o.kind === 'driving') { act('ok'); return; }
            if (o && o.bar) { act('return'); return; }
            if (overlay.covers(status)) { go('home'); return; }
            sendKey('Escape', 'press');
        }
    }
    async function closeApp() {
        closing = true; flow.cancel();
        if (pwView) password.clear(pwView);
        log.info('close');
        await syncVehicleAudio(false).catch(() => {});
        await client.stop('Lampa closed');
        frame = null;
        await Promise.resolve(ui.close('MAIN')).catch(() => {});
    }

    /* ---------------- Lampa session ---------------- */
    // Aborted starts (the app was hidden meanwhile) retry silently.
    const ABORTED = /abgebrochen|nicht freigegeben|Vordergrund|foreground/i;
    function launch() {
        if (mode !== 'lampa' || closing || starting || !serviceReady || !client.connected || !gate.check().allowed || client.child || now() < launchAfter) return;
        starting = true;
        lampa = Object.assign({}, lampa, { ready: false, bootTimeout: false, noNetwork: false, offsite: false, player: false });
        fault = null; resized = ''; currentURL = '';
        log.info('start ' + serverNow);
        (async () => {
            try {
                await client.setLocale(vehicleLocale).catch(e => log.warn('locale: ' + e.message));
                const server = serverNow;
                await client.start(server, { restore: true });
                // The backend restores the saved tabs and then ignores the start URL: a changed
                // "Сервер" setting, or a restored page off the Lampa site, needs a navigate.
                // The page's URL arrives as a 'navigation' event, possibly just after the reply.
                for (let i = 0; i < 20 && !currentURL && client.child; i++) await new Promise(res => setTimeout(res, 100));
                if (currentURL ? !onServer(currentURL, server) : sessionServer !== server) {
                    log.info('restored ' + (currentURL.slice(0, 80) || 'unknown page') + ', opening ' + server);
                    await client.navigate(server);
                }
                // A restored page re-sends 'ready' from its bootstrap: no readiness to carry over.
                sessionServer = server;
            } catch (e) {
                launchAfter = now() + LAUNCH_RETRY_MS;
                const msg = String(e && e.message || e || '');
                log.warn('start: ' + msg.slice(0, 300));
                if (!ABORTED.test(msg) && gate.check().allowed) { lastFailure = msg.slice(0, 160); show('app.note.startFailed'); }
            } finally { starting = false; }
        })();
    }
    function pauseMedia(why) {
        client.mediaAction('pause').catch(e => { if (!quiet(String(e && e.message))) log.warn('pause (' + why + '): ' + String(e && e.message).slice(0, 200)); });
    }
    // A failed reload/navigate leaves the page as it was: give its readiness back, or the
    // loading cover would stay until the next 'ready' hint.
    function keepReady(was) { return e => { if (was && !lampa.bootTimeout) lampa.ready = true; fail(e); }; }
    function navigateTo(url) {
        serverNow = url;
        const was = lampa.ready && !lampa.offsite;
        lampa = Object.assign({}, lampa, { ready: false, bootTimeout: false, noNetwork: false, offsite: false });
        if (client.child) client.navigate(url).then(() => { sessionServer = url; }, keepReady(was)); else launch();
    }
    function sendKey(name, kind) { keys.setGeneration(client.generation); keys.push(name, kind); }

    // Overlay buttons (status_model action ids).
    function act(id) {
        log.info('action ' + id);
        switch (id) {
            case 'close': return closeApp();
            case 'retry': svcAt = 0; launchAfter = 0; return launch();
            case 'wifi': return go('wifi');
            case 'check': return checkInternet();
            case 'reload': {
                const was = lampa.ready;
                lampa = Object.assign({}, lampa, { ready: false, bootTimeout: false, noNetwork: false });
                if (client.child) return client.reload().catch(keepReady(was));
                launchAfter = 0; return launch();
            }
            case 'mirror': return navigateTo(identity.mirror);
            case 'mainServer': return navigateTo(identity.home);
            case 'restart': fault = null; return safe(async () => { await client.stop('restart'); launchAfter = 0; launch(); });
            case 'return': lampa.offsite = false; return navigateTo(serverNow);
            case 'ok': sendKey('Escape', 'press'); return null;
        }
        return null;
    }

    /* ---------------- Wi-Fi ---------------- */
    // the uplink's own error text is English: show the localized meaning instead
    function wifiView() {
        if (!wifi) return null;
        const err = wifi.error ? L.t(wifiModel.errorKey(wifi.error), lang) : '';
        return Object.assign({}, wifi, { error: err, capabilities: { forget: !!(caps && caps.forget) } });
    }
    function refreshWifi() {
        if (wifiBusy || !client.connected || !gate.check().allowed) return;
        wifiBusy = true; wifiAt = now();
        client.wifiStatus().then(st => {
            wifi = st && typeof st === 'object' ? st : null;
            flowStatus(wifi);
        }, e => { if (String(e.message) !== 'not in foreground') wifi = wifi || { supported: false, error: e.message }; })
            .then(() => { wifiBusy = false; });
    }
    function connected() {
        show('app.note.connected', { ssid: flow.target ? flow.target.ssid : (wifi && wifi.ssid) || '' });
        if (mode === 'password') go('wifi');
        checkInternet();
        if (lampa.bootTimeout && client.child) act('reload');
    }
    // the scan's current/saved marks follow the latest status (a join or forget after the scan)
    function flowView() {
        const v = flow.view();
        if (!wifi) return v;
        const saved = Array.isArray(wifi.savedList) ? wifi.savedList : null;
        v.networks = wifiModel.sortNetworks(v.networks.map(n => Object.assign({}, n, { current: false, saved: saved ? saved.indexOf(n.ssid) >= 0 : n.saved })), wifi);
        return v;
    }
    function openWifi() {
        wifiPage = 0;
        if (flow.state === 'connected' || flow.state === 'failed' || flow.state === 'password') flow.cancel();
        refreshWifi();
        if ((!flow.networks.length || now() - scanAt > 30000) && flow.state !== 'scanning') scan();
    }
    function scan() {
        const op = flow.scan();
        if (!op) return;
        scanAt = now();
        client.wifiScan().then(r => flow.scanDone(r), e => { flow.scanFailed(e); log.warn('wifi scan: ' + e.message); });
    }
    function runConnect(op) {
        if (!op) return;
        const p = op.op === 'wifiReconnect' ? client.wifiReconnect() : client.wifiConnect(op.ssid, op.password);
        op.password = null;
        p.then(st => { if (st && typeof st === 'object' && 'connected' in st) { wifi = st; flowStatus(st); } wifiAt = 0; },
            e => { flow.connectFailed(e); log.warn('wifi connect: ' + e.message); afterFailure(); });
    }
    function flowStatus(st) {
        const was = flow.state;
        flow.onStatus(st);
        if (was !== 'connecting') return;
        if (flow.state === 'connected') connected();
        else if (flow.state === 'failed') { log.warn('wifi: ' + flow.errorKey); afterFailure(); }
    }
    function afterFailure() {
        // a wrong password goes back to the password screen with the error shown
        if (mode === 'password' && flow.target && flow.state === 'failed') {
            const ek = flow.errorKey, t = flow.target;
            flow.select({ ssid: t.ssid, secure: true, saved: false, signal: -60 });
            flow.errorKey = ek;
        }
    }
    function selectNetwork(net) {
        const op = flow.select(net);
        if (op) { runConnect(op); return; }
        if (flow.state === 'password') {
            pwView = password.create(net.ssid, { layouts: ['en', 'sym', lang === 'de' ? 'de' : 'ru'], layout: 'en' });
            go('password');
        }
    }
    function submitPassword(pw) {
        const op = flow.submitPassword(pw);
        // keep only the length, so the field still shows what was sent while connecting
        if (pwView) { pwView.sentLength = Array.from(String(pw || '')).length; pwView.password = ''; }
        runConnect(op);
    }
    function forget() {
        const ssid = (wifi && (wifi.ssid || (wifi.savedList && wifi.savedList[0]))) || '';
        if (!(caps && caps.forget)) { show('app.note.forgetHint'); return null; }
        return safe(async () => { await client.wifiForget(ssid); show('app.note.forgotten'); wifiAt = 0; refreshWifi(); });
    }
    function checkInternet() {
        if (checking || !client.connected) return null;
        checking = true;
        return client.network().then(p => { probe = p; }, fail).then(() => { checking = false; });
    }

    /* ---------------- vehicle audio (same pattern as the Browser) ---------------- */
    const vehicleAudio = new VehicleAudio({
        signals: ctx.signals, visible: () => gate.check().allowed,
        requestFocus: async () => {
            const wanted = () => audioWanted && !closing && ui.isVisible('MAIN');
            if (!wanted()) throw new Error('audio-not-visible');
            await ui.open('MAIN');
            if (!wanted()) throw new Error('audio-not-visible');
            if (ui.hasFocus && !ui.hasFocus('MAIN')) throw new Error('audio-focus-unavailable');
            visible();
        },
        start: () => client.request('audioRoute', { enabled: true }),
        stop: () => (client.child && gate.check().allowed ? client.request('audioRoute', { enabled: false }) : Promise.resolve()),
        onStatus: st => { vehicleAudioStatus = st; if (st.connected) audioRetry = 0; }
    });
    function syncVehicleAudio(wanted) {
        audioWanted = !!wanted;
        if (!audioWanted) { audioSync = null; return vehicleAudio.release(); }
        if (audioSync) return audioSync;
        const work = (async () => {
            const st = await client.request('audioStatus');
            audioInfo = st;
            if (audioSync !== work || !audioWanted || !gate.check().allowed) throw new Error('audio-not-visible');
            if (st.route === 'mgu-smartx') {
                if (st.bridgeReady !== true) { await vehicleAudio.release(); throw new Error('audio-output-unavailable'); }
                await vehicleAudio.acquire();
            }
        })().then(r => { if (audioSync === work) audioSync = null; return r; }, e => { if (audioSync === work) audioSync = null; throw e; });
        audioSync = work;
        return work;
    }
    function syncAudio() {
        // pause mode while covered: the video is paused, the route goes; audio mode keeps it
        const wanted = gate.check().allowed && !closing && (audioTesting || (media.audible === true && !drive.pause));
        if (wanted && now() < audioRetry) return;
        if (wanted === audioWanted && !wanted) return;
        syncVehicleAudio(wanted).catch(e => { if (e.message === 'audio-not-visible') return; audioRetry = now() + 10000; log.warn('vehicle audio: ' + e.message); });
    }
    function audioLine() {
        const a = audioInfo;
        if (a && a.route === 'mgu-smartx') {
            if (vehicleAudioStatus.connected) return { key: 'app.audio.connected', tone: 'ok' };
            if (vehicleAudioStatus.reason === 'connecting') return { key: 'app.audio.connecting', tone: 'warn' };
            if (vehicleAudioStatus.reason === 'audio-source-busy') return { key: 'app.audio.busy', tone: 'warn' };
            if (vehicleAudioStatus.reason === 'audio-route-interrupted') return { key: 'app.audio.interrupted', tone: 'warn' };
            if (vehicleAudioStatus.reason !== 'idle') return { key: 'app.audio.notReady', tone: 'warn' };
            return a.bridgeReady ? { key: 'app.audio.ready', tone: 'dim' } : { key: 'app.audio.notReady', tone: 'warn' };
        }
        if (a) return { key: 'app.audio.default', tone: 'warn' };
        return { key: 'app.audio.none', tone: 'dim' };
    }
    async function audioTest() {
        if (audioTesting) return;
        audioTesting = true;
        try {
            try { await syncVehicleAudio(true); } catch (e) { if (e.message !== 'audio-not-visible') log.warn('audio test route: ' + e.message); }
            await client.request('audioTest');
            audioInfo = await client.request('audioStatus');
            show('app.audio.tested');
        } finally { audioTesting = false; syncAudio(); }
    }

    /* ---------------- client events ---------------- */
    client.on('connection', on => { if (!on) { serviceReady = false; frame = null; caps = null; capsRetry = 0; } svcAt = 0; });
    client.on('ready', () => {
        serviceReady = true; resized = ''; wifiAt = 0; capsRetry = 0;
        log.info('backend ready');
        loadCaps();
        launch();
    });
    // The kit starts the app before MAIN is shown and requests need the foreground:
    // tick() retries until it worked.
    function loadCaps() {
        if (caps || capsBusy || !client.connected || !gate.check().allowed || now() < capsRetry) return;
        capsBusy = true;
        client.capabilities().then(c => { caps = c && typeof c === 'object' ? c : {}; log.info('backend ' + (c && c.version) + ', forget ' + !!(c && c.forget)); },
            e => { capsRetry = now() + 5000; if (!quiet(String(e && e.message))) log.warn('capabilities: ' + e.message); })
            .then(() => { capsBusy = false; });
    }
    client.on('frame', f => { frame = f; setImage(IMAGE, f.width, f.height, f.rgba); markDirty(IMAGE, f.dirty); });
    client.on('started', () => { fault = null; resized = ''; log.info('lampa started'); });
    client.on('blocked', reason => {
        frame = null; media = {}; resized = ''; keys.cancel();
        if (reason) log.info('blocked: ' + reason);
        syncVehicleAudio(false).catch(() => {});
    });
    client.on('fault', e => { fault = String(e && e.message || e); log.warn('fault: ' + fault); });
    client.on('version', v => { engineProduct = typeof v === 'string' ? v.slice(0, 100) : ''; });
    client.on('network', v => { if (v && typeof v === 'object') probe = v; });
    client.on('navigation', url => { currentURL = String(url || ''); const s = onSite(currentURL); if (s !== null) lampa.offsite = !s; });
    client.on('navigationState', s => { if (s && s.url) { currentURL = String(s.url); const o = onSite(currentURL); if (o !== null) lampa.offsite = !o; } });
    client.on('tabs', list => {
        // Lampa runs in one tab: close every popup window it (or an ad) opens, and any
        // other background tab (e.g. restored from an older session).
        list = Array.isArray(list) ? list : [];
        const active = list.filter(t => t && t.active && !t.popup).length;
        list.forEach(t => {
            if (!t || !t.id || closedTabs[t.id]) return;
            if (t.popup || (!t.active && active > 0)) {
                closedTabs[t.id] = true;
                log.info('closing ' + (t.popup ? 'popup ' : 'tab ') + String(t.url || '').slice(0, 80));
                client.closeTab(t.id).catch(e => { delete closedTabs[t.id]; log.warn('closeTab: ' + e.message); });
            }
        });
    });
    client.on('media', m => { media = m && typeof m === 'object' ? m : {}; syncAudio(); });
    client.on('lampa', ev => {
        if (!ev || typeof ev !== 'object') return;
        const e = axis.lampaEffect(ev);
        if (e.ready) { lampa.ready = true; lampa.bootTimeout = false; lampa.noNetwork = false; }
        if (e.controller !== undefined) lampa.controller = e.controller;
        if (e.player !== undefined) lampa.player = e.player;
        if (ev.type === 'boot-timeout') { lampa.bootTimeout = true; lampa.noNetwork = ev.noNetwork === true; log.warn('lampa boot timeout' + (lampa.noNetwork ? ' (no network)' : '')); }
        if (ev.type === 'storage-error') log.warn('lampa: localStorage unavailable');
        if (ev.type === 'codec') {
            log.warn('lampa: unsupported codec' + (ev.video ? ' (no video: HEVC?)' : '') + (ev.audio ? ' (no audio: AC-3/E-AC-3?)' : ''));
            show(ev.video ? 'app.note.codecVideo' : 'app.note.codecAudio', null, 9000);
        }
        if (e.mode === 'home' && mode === 'lampa' && !overlay.covers(status)) go('home');
        if (ev.type !== 'controller') log.info('lampa ' + ev.type);
    });
    client.on('diagnostic', text => log.warn(String(text).slice(0, 200)));

    /* ---------------- visibility ---------------- */
    function visible() {
        const v = !!(ui.isVisible('MAIN') && (!ui.hasFocus || ui.hasFocus('MAIN')));
        gate.setVisible(v);
        if (!v && wasVisible) { syncVehicleAudio(false).catch(() => {}); rotary.reset(); }
        if (v && !wasVisible) { closing = false; launchAfter = 0; wifiAt = 0; launch(); }
        wasVisible = v;
    }
    if (typeof ui.onVisible === 'function') ui.onVisible(visible);
    if (typeof ui.onFocus === 'function') ui.onFocus(visible);
    visible();
    const visTimer = setInterval(visible, 100);
    if (visTimer.unref) visTimer.unref();

    if (deps.shutdown && deps.shutdown.register) deps.shutdown.register(() => {
        closing = true;
        const stop = () => client.stop('Lampa ended');
        return syncVehicleAudio(false).then(stop, stop);
    });

    /* ---------------- HMI buttons, controller, touch ---------------- */
    ['BTN_HOME', 'BTN_BACK', 'BTN_STOP'].forEach(id => { if (ctx.hideButton) ctx.hideButton(id); });
    if (ui.onClick) {
        ui.onClick('BTN_HOME', () => go('home'));
        ui.onClick('BTN_BACK', () => back());
        ui.onClick('BTN_STOP', () => safe(closeApp));
    }
    function shellInput() { return mode !== 'lampa' || overlay.covers(status); }
    function event(ev) {
        if (mode === 'boot') return;
        if (!shellInput()) {
            if (ev.press === 'long') { back(); return; }
            const list = axis.keysFor(ev, axis.axisFor(lampa.controller, store.get('axis')));
            list.forEach(k => sendKey(k.key, k.kind));
            return;
        }
        if (ev.rotate) focusStep(ev.rotate);
        else if (ev.tilt) tiltFocus(ev.tilt);
        else if (ev.press === 'short') pressFocus();
        else if (ev.press === 'long') back();
    }
    function input(v) {
        if (!gate.check().allowed) { rotary.reset(); return false; }
        rotary.feed(v).forEach(event);
        return true;
    }
    if (deps.setControllerHandler) deps.setControllerHandler(input);
    if (ctx.controller && ctx.controller.onInput) ctx.controller.onInput(input);

    let page = null;
    const touch = TouchBridge.install(ctx.display, {
        active: () => mode === 'lampa' && !!frame && gate.check().allowed && !overlay.covers(status),
        page: () => page,
        viewport: () => client.viewport || (frame ? { width: frame.width, height: frame.height } : null),
        token: () => currentURL + '|' + client.generation,
        tap: (x, y) => client.tap(x, y),
        scroll: (dy, o) => client.scroll(dy, o),
        // Drags go to Lampa as touch events when the backend has the 'touch' op (0.1.1+).
        drag: () => !!(caps && Array.isArray(caps.ops) && caps.ops.indexOf('touch') >= 0),
        touch: (phase, x, y) => client.touch(phase, x, y),
        onTouch: () => keys.cancel()
    });
    if (ctx.onScroll) ctx.onScroll(() => false);

    /* ---------------- per frame ---------------- */
    function aboutInfo() {
        const vs = { app: (ctx.spec && ctx.spec.version) || '', runtime: svc && svc.version || '', engine: caps && caps.engine && caps.engine.version || '' };
        const m = /Chrome\/([0-9.]+)/.exec(engineProduct || (caps && caps.engine && caps.engine.product) || '');
        vs.chromium = m ? m[1] : '';
        const upState = wifi ? (wifi.uplink || (wifi.connected ? 'online' : 'down')) : null;
        const up = !wifi ? null : upState === 'online' ? (wifi.ssid ? { key: 'app.uplink.online', args: { ssid: wifi.ssid }, tone: 'ok' } : { key: 'app.uplink.onlineNoSsid', tone: 'ok' })
            : upState === 'down' || upState === 'offline' || wifi.supported === false ? { key: 'app.uplink.down', tone: 'crit' } : { key: 'app.uplink.searching', tone: 'warn' };
        const svState = !svc ? 'missing' : statusModel.FAILED.indexOf(svc.state) >= 0 ? 'failed' : svc.state === 'waiting_for_app' ? 'waiting_for_app' : svc.state === 'missing' ? 'missing' : 'starting';
        const sv = conn() ? (svc && svc.pid ? { key: 'app.service.running', args: { pid: svc.pid }, tone: 'ok' } : { key: 'app.service.runningNoPid', tone: 'ok' })
            : { key: 'app.service.state.' + svState, tone: svState === 'starting' ? 'warn' : 'crit' };
        const lp = lampa.ready ? { key: 'app.lampa.ready', args: { controller: lampa.controller || '—' }, tone: 'ok' }
            : lampa.bootTimeout ? { key: 'app.lampa.timeout', tone: 'crit' } : client.child ? { key: 'app.lampa.loading', tone: 'warn' } : { key: 'app.lampa.stopped', tone: 'dim' };
        return {
            versions: vs, experimental: true, audio: audioLine(), uplink: up, service: sv, lampa: lp, audioTesting: audioTesting,
            diag: [['diag.generation', String(client.generation)], ['diag.lastError', fault || (!conn() && svc && svc.error) || lastFailure || client.lastError || 'diag.none'],
                ['diag.uptime', clock(now() - t0)], ['diag.log', 'journalctl -u ' + identity.toolId + '-backend']]
        };
    }
    function conn() { return client.connected === true && serviceReady; }
    function tick() {
        const t = now();
        if (t - langAt > 10000) { langAt = t; const l = L.fromVehicle(ctx.app); if (l !== lang) { lang = l; vehicleLocale = rawLocale(); } }
        if (t - svcAt > SVC_POLL_MS) { svcAt = t; svc = readStatus(); }
        if (conn()) loadCaps();
        const held = rotary.poll();
        if (held.length && gate.check().allowed) held.forEach(event);
        if (conn() && gate.check().allowed && t - wifiAt > (flow.state === 'connecting' ? 1000 : wifiModel.pollInterval(mode === 'wifi' || mode === 'password'))) refreshWifi();
        flow.tick();
        if (flow.state === 'failed' && mode === 'password') afterFailure();
        const ps = parked.state();
        drive = driveGate.update({ driveMode: store.get('driveMode'), parked: ps, media: { playing: media.playing === true, player: lampa.player === true || media.playerMode === true } });
        if (drive.pauseNow && client.child) { log.info('drive gate: pause (' + drive.reason + ')'); pauseMedia('drive'); }
        if (drive.cover && audioWanted && drive.pause) syncAudio();
        status = statusModel.evaluate({
            svc: conn() ? { state: 'running' } : svc, conn: conn(), wifi: wifi, probe: probe, lampa: lampa, fault: fault,
            drive: drive, driveMode: store.get('driveMode'), mode: mode === 'boot' ? 'home' : mode, onMirror: serverNow === identity.mirror
        });
        if (mode === 'boot') {
            // same rule as status_model: without Wi-Fi control only a failed probe means offline
            const off = wifi && (wifi.supported === false ? !!probe && probe.https === false : wifi.uplink ? wifi.uplink !== 'online' : wifi.connected !== true);
            if ((conn() && wifi) || t - t0 > BOOT_MAX_MS || (svc && svc.state !== 'running' && t - t0 > 800))
                go(store.get('startMode') === 'lampa' && !off && conn() ? 'lampa' : 'home');
        }
        launch();
        return ps;
    }
    // Keeps the ring on a real target. While the user has not moved it (it is still where the
    // app put it), it follows the screen's preferred key, e.g. onto the first network once a
    // scan has finished, or onto Wi-Fi when the home screen goes offline.
    function ensureFocus(preferred) {
        if (!targets.length) return;
        const k = focusKey(), has = key => !!key && targets.some(x => x.key === key);
        if (has(k) && !(k === autoFocus && has(preferred) && preferred !== k)) return;
        autoFocus = has(preferred) ? preferred : targets[0].key;
        setFocus(autoFocus);
    }
    // The toast sits in the free middle of the header band (titles end left of x 560, the
    // Wi-Fi pager and the home chip start right of x 1040), never over buttons or rows.
    // The password screen has its keyboard there: it uses the gap above Cancel/Connect.
    function drawNote(cv) {
        if (!note || now() > noteUntil) return;
        const u = W.ui(cv, T, { lang: lang }), size = T.size.caption, msg = u.t(note.key, note.args);
        let box;
        if (mode === 'password') {
            box = { x: T.margin, w: 464, y: 446, lines: [W.fit(u, msg, size, 464 - 48)], h: 52 };
        } else {
            const maxW = 480, lines = W.wrap(u, msg, size, maxW - 64, 2);
            const w = Math.min(maxW, Math.max.apply(null, lines.map(l => W.width(u, l, size))) + 64);
            box = { x: 800 - w / 2, w: w, y: 16, lines: lines, h: lines.length > 1 ? 92 : 64 };
        }
        cv.roundRect(box.x, box.y, box.w, box.h, 26, T.line);
        cv.roundRect(box.x + 1, box.y + 1, box.w - 2, box.h - 2, 25, T.toast);
        const first = W.mid(box.y + box.h / 2, size) - (box.lines.length - 1) * 14;
        box.lines.forEach((l, i) => W.text(u, l, box.x + (box.w - W.width(u, l, size)) / 2, first + i * 28, size, T.text));
    }
    function draw() {
        const ps = tick();
        const cv = ctx.canvas(PAGE_W, PAGE_H).clear(T.bg), bottom = PAGE_H + (cv.extra || 0);
        const base = { lang: lang, focus: focusKey(), now: now() };
        page = null;
        if (mode === 'boot') {
            overlay.draw(cv, T, Object.assign({}, base, { status: { overlay: { kind: 'starting', title: 'status.loading', actions: [], spinner: true } } }), {});
        } else if (mode === 'lampa') {
            const o = status.overlay, hidePage = o && (o.kind === 'driving' || o.kind === 'starting' || o.kind === 'loading');
            if (frame && gate.check().allowed && !hidePage) { page = { x: 0, y: 0, w: PAGE_W, h: bottom }; cv.image(IMAGE, 0, 0, PAGE_W, bottom); }
            if (client.child && gate.check().allowed) {
                const h = Math.max(200, Math.min(720, Math.round(VIEW_W * bottom / PAGE_W))), zoom = store.get('zoom'), key = VIEW_W + 'x' + h + '@' + zoom;
                if (key !== resized && now() >= resizeRetry) {
                    resized = key;
                    client.resize(VIEW_W, h, zoom).then(() => { resizeRetry = 0; }, e => { if (resized === key) resized = ''; resizeRetry = now() + 500; log.warn('resize: ' + e.message); });
                }
            }
            const kind = o ? o.kind : null;
            if (kind !== lastOverlay) { lastOverlay = kind; autoFocus = o && !o.bar ? overlay.focusFor(status) : null; setFocus(autoFocus); }
            overlay.draw(cv, T, Object.assign({}, base, { focus: focusKey(), status: status, speed: ps.speed, driveMode: DG.mode(store.get('driveMode')) }), { act: act });
        } else if (mode === 'home') {
            home.draw(cv, T, Object.assign({}, base, { status: status, wifi: wifiView(), server: serverNow, session: !!client.child }),
                { watch: () => go('lampa'), wifi: () => go('wifi'), settings: () => go('settings'), close: () => safe(closeApp) });
        } else if (mode === 'wifi') {
            wifiScreen.draw(cv, T, Object.assign({}, base, { wifi: wifiView(), flow: flowView(), page: wifiPage, probe: probe, checking: checking, canForget: !!(caps && caps.forget) }), {
                back: () => go('home'), scan: scan, select: selectNetwork, reconnect: () => runConnect(flow.reconnect()), forget: forget,
                check: checkInternet, page: i => { wifiPage = Math.max(0, i | 0); }
            });
        } else if (mode === 'password') {
            password.draw(cv, T, Object.assign({}, base, { view: pwView, busy: flow.state === 'connecting', errorKey: flow.errorKey }),
                { back: () => { flow.cancel(); go('wifi'); }, connect: submitPassword });
        } else if (mode === 'settings') {
            settings.draw(cv, T, Object.assign({}, base, { view: settingsView, store: store.data(), servers: { main: identity.home, mirror: identity.mirror }, about: aboutInfo() }), {
                back: () => go('home'), set: setting, focus: k => setFocus(k, true), audioTest: () => safe(audioTest),
                resetLampa: () => client.request('clearBrowserData', { kind: 'sites' }).then(() => { show('app.note.reset'); lampa.ready = false; launchAfter = 0; },
                    e => { lastFailure = String(e && e.message || e || '').slice(0, 160); log.warn('reset: ' + lastFailure); throw e; })
            });
        }
        drawNote(cv);
        targets = (cv.targets || []).slice();
        if (shellInput() && mode !== 'boot') {
            const pref = mode === 'home' ? home.focusFor(status) : mode === 'wifi' ? wifiScreen.initialFocus({ flow: flow.view() })
                : mode === 'password' ? password.initialFocus : mode === 'settings' ? settings.focusFor(settingsView) : overlay.focusFor(status);
            ensureFocus(pref);
        }
        cv.scroll = false;
        return ui.image('MAIN_GFX', cv);
    }
    function setting(key, value) {
        let changed = false;
        try { changed = store.set(key, value); } catch (e) { fail(e); return; }
        if (!changed) return;
        log.info('setting ' + key + ' = ' + value);
        if (key === 'zoom') resized = '';
        if (key === 'server') navigateTo(value);
    }

    if (ctx.loop) ctx.loop('MAIN', 12, draw);
    log.info('Lampa ' + ((ctx.spec && ctx.spec.version) || '') + ' started, language ' + lang + ', start ' + store.get('startMode'));

    return {
        mode: () => mode, go: go, input: input, draw: draw, act: act, back: back, client: client, store: store, flow: flow, keys: keys,
        close: closeApp, touch: touch, visible: visible,
        state: () => ({ mode: mode, lampa: Object.assign({}, lampa), status: status, drive: drive, wifi: wifi, probe: probe, serverNow: serverNow, focus: focusKey(), targets: targets.map(x => x.key), media: media, caps: caps, note: note && now() <= noteUntil ? note.key : null, about: aboutInfo() }),
        destroy: () => { clearInterval(visTimer); client.destroy(); touch.uninstall(); }
    };
}

module.exports = { start: start, onSite: onSite, onServer: onServer, IMAGE: IMAGE };
