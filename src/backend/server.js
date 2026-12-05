'use strict';
// mgu-lampa backend (uid 3917). Fork of mgu-browser backend/server.js (MIT,
// Copyright (c) 2026 Leon Pllana and contributors), ARCHITECTURE §5.1:
// - paths and identity come from identity.json (lampa_identity.js);
// - no phone remote (remote_control.js is not part of this tool);
// - a reduced op set plus wifiForget and capabilities;
// - start/navigate accept only the Lampa server and its mirror (DECISIONS #9);
// - the page bootstrap's 'lampa' hints are forwarded to the frontend.
// createBackend() holds the protocol logic with injected dependencies, so the
// tests and dev/linux_backend.js run it without Chromium or root.
const fs = require('fs'), net = require('net');
const Local = require('./lampa_identity');
const Channel = Local.requireShared('ipc_protocol');
const URLPolicy = require('./url_policy');

const OPS = ['network', 'start', 'navigate', 'tap', 'hover', 'drag', 'key', 'text', 'scroll', 'touch', 'back', 'reload', 'stopLoading',
    'resize', 'closeTab', 'mediaAction', 'mediaCapabilities', 'audioStatus', 'audioRoute', 'audioTest', 'clearBrowserData',
    'locale', 'dialogState', 'dialogReply', 'wifiStatus', 'wifiScan', 'wifiConnect', 'wifiReconnect', 'wifiForget',
    'capabilities', 'stop'];
const EVENTS = ['started', 'blocked', 'fault', 'version', 'navigation', 'navigationState', 'loading', 'input', 'tabs', 'media',
    'dialog', 'viewport', 'lampa'];
const LEASE_MS = 1500;

// True when `value` is an http(s) URL on one of the allowed Lampa sites:
// same origin, and a path inside the site's base path (the mirror lives
// under /lampa/ on a shared GitHub Pages host).
function lampaURL(value, sites) {
    if (!URLPolicy.allowed(value)) return false;
    let u;
    try { u = new (require('url').URL)(value); } catch (e) { return false; }
    return (sites || Local.sites()).some(s => {
        if (u.origin !== s.origin) return false;
        return u.pathname.indexOf(s.path) === 0 || u.pathname + '/' === s.path;
    });
}

// The document a URL belongs to: the URL without query and fragment. A change of
// only these (history.pushState, #hash) stays in the same document.
function documentOf(value) { return String(value || '').replace(/[?#][\s\S]*$/, ''); }

function engineInfo(root) {
    const info = { root: root || '', version: null };
    if (!root) return info;
    let real = root;
    try { real = fs.realpathSync(root); } catch (e) {}
    const m = /\/versions\/(\d+\.\d+\.\d+)\/engine\/?$/.exec(real);
    if (m) info.version = m[1];
    return info;
}

function backendVersion() {
    const path = require('path');
    for (const file of [path.join(__dirname, '..', 'component.json'), path.join(__dirname, '..', '..', 'package.json')]) {
        try { const v = JSON.parse(fs.readFileSync(file, 'utf8')).version; if (typeof v === 'string' && /^\d+\.\d+\.\d+/.test(v)) return v; } catch (e) {}
    }
    return 'unknown';
}

// options:
//   createBrowser({gate, frameReady}) -> BrowserSession-like EventEmitter
//   wifi(message) -> Promise                 broker client (wifi_control.js)
//   networkProbe() -> Promise<{dns,https,...}>
//   peerUid(socket) -> uid (throws when unknown)
//   appUid                                   the only accepted peer uid
//   files {serviceState, renderPerformance, pageDiagnostic, engineDiagnostic, networkProbe, uplinkStatus}
//   sites [{origin, host, path}]             allowed Lampa sites
//   version, engine {root, version}
//   writeFile(file, text)                    defaults to fs.writeFileSync, errors ignored
//   log(text)                                defaults to console.error
//   uplinkPollMs                             default 2000; 0 disables polling
function createBackend(options) {
    const o = options || {};
    const files = o.files || {};
    const log = o.log || (text => console.error(text));
    const write = (file, text) => { if (!file) return; try { (o.writeFile || fs.writeFileSync)(file, text); } catch (e) {} };
    const sites = o.sites || Local.sites();
    const now = () => { const t = process.hrtime(); return t[0] * 1000 + t[1] / 1e6; };
    let owner = null, allowed = false, updated = 0, generation = 0, phase = 'idle';
    let lastNetwork = null, lastNetworkStamp = '', lastNetworkProbe = 0, product = null, closed = false;

    const gate = { onBlock: null, check() { return { allowed: allowed && now() - updated >= 0 && now() - updated < LEASE_MS }; } };
    const frameSender = require('./frame_delta').sender({ owner: () => owner, allowed: () => gate.check().allowed, generation: () => generation });
    const browser = o.createBrowser({ gate: gate, frameReady: () => frameSender.canSend() });

    function status() {
        write(files.serviceState, JSON.stringify({ uid: process.getuid(), connected: !!owner, allowed: allowed, generation: generation, phase: phase, pid: process.pid }));
    }
    function stop(reason) { allowed = false; browser.stop(reason); phase = 'idle'; status(); }
    function sendNetwork(result) {
        lastNetwork = result; write(files.networkProbe, JSON.stringify(result));
        if (owner) owner.json({ event: 'network', value: result });
    }
    function probe() { lastNetworkProbe = now(); return Promise.resolve().then(() => o.networkProbe()).then(sendNetwork, () => {}); }

    async function capabilities() {
        let forget = false, wifi = null;
        try {
            const r = await o.wifi({ op: 'capabilities' });
            forget = !!(r && r.forget === true);
            if (r && typeof r === 'object') wifi = { openNetworks: r.openNetworks === true, uplinkVersion: typeof r.uplinkVersion === 'string' ? r.uplinkVersion.slice(0, 40) : null };
        } catch (e) {
            try { const s = await o.wifi({ op: 'status' }); forget = !!(s && s.capabilities && s.capabilities.forget === true); } catch (ignore) {}
        }
        const engine = Object.assign({}, o.engine || {}, { product: product });
        return { forget: forget, wifi: wifi, version: o.version || 'unknown', engine: engine, ops: OPS.slice() };
    }
    function requireLampa(url) { if (!lampaURL(url, sites)) throw new Error('Only the Lampa server or its mirror may be opened'); }
    function startOptions(value) { return value && typeof value === 'object' && value.restore === true ? { restore: true } : undefined; }

    async function dispatch(message) {
        switch (message.op) {
            case 'network': return o.networkProbe();
            case 'start': requireLampa(message.url); return browser.start(message.url, startOptions(message.options));
            case 'navigate': requireLampa(message.url); return browser.navigate(message.url);
            case 'tap': return browser.tap(message.x, message.y, message.options);
            case 'hover': return browser.hover(message.x, message.y, message.modifiers);
            case 'drag': return browser.drag(message.points, message.options);
            case 'key': return browser.key(String(message.key).slice(0, 30), message.modifiers || message.shift === true);
            case 'text': return browser.text(message.text, message.options);
            case 'scroll': return browser.scroll(message.delta, message.options);
            case 'touch': return browser.touch(String(message.phase), message.x, message.y);
            case 'back': return browser.back();
            case 'reload': return browser.reload();
            case 'stopLoading': return browser.stopLoading();
            case 'resize': return browser.resize(message.width, message.height, message.zoom);
            case 'closeTab': return browser.closeTab(message.tabId);
            case 'mediaAction': return browser.mediaAction(message.action);
            case 'mediaCapabilities': return browser.mediaCapabilities();
            case 'audioStatus': return browser.audioStatus();
            case 'audioRoute': return browser.audioRoute(message.enabled);
            case 'audioTest': return browser.audioTest();
            case 'clearBrowserData': return browser.clearBrowserData(message.kind);
            case 'locale': {
                const lampa = browser.lampaLocale ? browser.lampaLocale(message.locale) : {};
                await browser.setLocale(message.locale);
                return lampa;
            }
            case 'dialogState': return browser.dialogState();
            case 'dialogReply': return browser.dialogReply(message.dialogId, message.accept, message.promptText);
            case 'wifiStatus': return o.wifi({ op: 'status' });
            case 'wifiScan': return o.wifi({ op: 'scan' });
            case 'wifiConnect': {
                const request = { op: 'connect', ssid: message.ssid, password: message.password };
                message.password = null;
                try { return await o.wifi(request); } finally { request.password = null; }
            }
            case 'wifiReconnect': return o.wifi({ op: 'reconnect' });
            case 'wifiForget': return o.wifi({ op: 'forget', ssid: message.ssid });
            case 'capabilities': return capabilities();
            case 'stop': browser.stop('Browser closed'); return {};
            default: throw new Error('Unknown backend operation');
        }
    }

    browser.on('frame', frame => frameSender.send(frame));
    browser.on('tabSelected', () => frameSender.reset());
    browser.on('version', value => { product = typeof value === 'string' ? value.slice(0, 100) : null; });
    // Lampa changes the URL (history.pushState, push_state:true) on every activity and
    // select: such same-document changes keep the picture, only a new document or a
    // block needs a full frame.
    let lastDocument = null;
    browser.on('started', () => { lastDocument = null; });
    EVENTS.forEach(event => browser.on(event, value => {
        if (event === 'blocked') { lastDocument = null; frameSender.reset(); }
        if (event === 'navigation') { const doc = documentOf(value); if (doc !== lastDocument) { lastDocument = doc; frameSender.reset(); } }
        if (owner) owner.json({ event: event, value: event === 'fault' ? String(value && value.message || value) : value });
    }));
    // No UI for these in Lampa: decline instead of leaving the page waiting.
    browser.on('permission', value => { if (value && value.state === 'requested' && browser.permissionAnswer) browser.permissionAnswer(value.id, 'denied').catch(() => {}); });
    browser.on('auth', value => { if (value && value.id && !value.busy && browser.authReply) browser.authReply(value.id, { cancel: true }).catch(() => {}); });
    browser.on('fileChooser', value => { if (value && value.id && browser.cancelFileChooser) { try { browser.cancelFileChooser(value.id); } catch (e) {} } });
    browser.on('performance', value => write(files.renderPerformance, JSON.stringify(value)));
    browser.on('started', () => {
        phase = 'running'; status();
        [3000, 12000, 25000].forEach(ms => setTimeout(() => {
            if (browser.child && browser.pageInfo) browser.pageInfo().then(r => write(files.pageDiagnostic, r.result.value)).catch(() => {});
        }, ms));
    });
    browser.on('fault', e => { phase = 'fault'; status(); log(String(e && e.message || e)); });
    browser.on('diagnostic', text => {
        if (!/sandbox|FATAL|browser-exit|error while loading|symbol lookup|\[page/i.test(text)) return;
        const file = files.engineDiagnostic;
        try { if (file && (!fs.existsSync(file) || fs.statSync(file).size < 65536)) fs.appendFileSync(file, text.trim().slice(0, 1600) + '\n'); } catch (e) {}
        log(text.trim().slice(0, 800));
    });

    function connection(socket) {
        let uid;
        try { uid = o.peerUid(socket); } catch (e) { socket.destroy(); return; }
        if (uid !== o.appUid || owner || closed) { socket.destroy(); return; }
        const channel = owner = new Channel(socket);
        channel.json({ event: 'ready' });
        if (lastNetwork) channel.json({ event: 'network', value: lastNetwork });
        status();
        channel.on('closed', () => { if (owner === channel) { owner = null; stop('Frontend disconnected'); } });
        channel.on('frame', () => socket.destroy());
        channel.on('json', async message => {
            if (!message || typeof message !== 'object' || Array.isArray(message)) return socket.destroy();
            if (message.op === 'keyframe') { frameSender.reset(); return; }
            if (message.op === 'state') {
                if (message.frames === 2) channel.frameProtocol = 2;
                if (typeof message.allowed !== 'boolean' || !Number.isInteger(message.generation) || message.generation < 0 || message.generation > 0xffffffff) return socket.destroy();
                const next = message.allowed === true, changed = allowed !== next || generation !== (Number(message.generation) >>> 0);
                generation = Number(message.generation) >>> 0; updated = now();
                if (allowed && !next) stop('Frontend not in foreground');
                allowed = next;
                if (changed) status();
                return;
            }
            if (!Number.isInteger(message.id)) return socket.destroy();
            try {
                const result = await dispatch(message);
                channel.json({ id: message.id, result: result || {} });
            } catch (e) {
                channel.json({ id: message.id, error: String(e && e.message || e) });
            } finally {
                message.password = null;
            }
        });
    }

    const server = net.createServer(connection);
    const lease = setInterval(() => { if (allowed && !gate.check().allowed) stop('Frontend does not respond'); }, 100);
    const uplinkPoll = o.uplinkPollMs === 0 ? null : setInterval(() => {
        let state;
        try { state = JSON.parse(fs.readFileSync(files.uplinkStatus, 'utf8')); } catch (e) { return; }
        if (state && state.connected && (state.updated !== lastNetworkStamp || ((!lastNetwork || !lastNetwork.https) && now() - lastNetworkProbe > 15000))) {
            lastNetworkStamp = state.updated; probe();
        }
    }, o.uplinkPollMs || 2000);

    function close() {
        if (closed) return browser.closing || Promise.resolve();
        closed = true; clearInterval(lease); if (uplinkPoll) clearInterval(uplinkPoll);
        stop('Backend stopped');
        if (browser.destroy) browser.destroy();
        if (owner) owner.socket.destroy();
        try { server.close(); } catch (e) {}
        return Promise.resolve(browser.closing);
    }

    return {
        server: server, browser: browser, gate: gate, connection: connection, dispatch: dispatch, close: close, probe: probe,
        status: status, capabilities: capabilities,
        get owner() { return owner; }, get allowed() { return allowed; }, get phase() { return phase; }
    };
}

function main() {
    const identity = Local.identity(), paths = Local.paths(identity);
    const APP_UID = Number(process.env.MGU_BROWSER_APP_UID), SERVICE_UID = Number(process.env.MGU_BROWSER_UID);
    const ENGINE = process.env.MGU_BROWSER_ENGINE_ROOT;
    if (!Number.isInteger(APP_UID) || APP_UID < 12203 || SERVICE_UID !== process.getuid() || SERVICE_UID !== identity.serviceUid || !ENGINE) throw new Error('Verified runtime identity required');
    const Browser = require('./browser_session'), peer = require('./peer_uid.node');
    const { SecureBrowserData } = require('./secure_browser_data');
    const profileStore = new SecureBrowserData(paths.protectedData);
    const audioGid = Number(process.env.MGU_BROWSER_AUDIO_GID);
    const vehicleAudio = Number.isInteger(audioGid) && audioGid > 0 && audioGid <= 65535 ? { binary: paths.audioBridge, gid: audioGid } : null;
    const backend = createBackend({
        createBrowser: g => new Browser({ gate: g.gate, frameReady: g.frameReady, mediaDisabled: false, cdmConfig: paths.cdmConfig, binary: paths.binary,
            profileRoot: paths.profileRoot, fileRoot: paths.fileRoot, profileStore: profileStore, viewport: { width: 1280, height: 480 }, vehicleAudio: vehicleAudio,
            env: { FONTCONFIG_FILE: ENGINE + '/fonts.conf', CHROME_DEVEL_SANDBOX: ENGINE + '/chrome-sandbox' } }),
        wifi: require('./wifi_control').create(paths.wifiSocket),
        networkProbe: require('./network_probe'),
        peerUid: socket => peer.peerUid(socket._handle.fd),
        appUid: APP_UID,
        files: paths,
        sites: Local.sites(identity),
        version: backendVersion(),
        engine: engineInfo(ENGINE)
    });
    const SOCKET = paths.socket;
    try { fs.unlinkSync(SOCKET); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    backend.server.listen(SOCKET, () => {
        // group first, then widen to 0660: no window in which the launcher's group can connect
        fs.chownSync(SOCKET, SERVICE_UID, APP_UID); fs.chmodSync(SOCKET, 0o660); backend.status();
        if (process.env.MGU_BROWSER_STATUS_FD === '3') fs.writeSync(3, 'MGU_BROWSER_BACKEND_READY\n');
        console.log('Lampa backend ready for the registered ' + identity.appId + ' frontend');
        backend.probe();
    });
    let shuttingDown = false;
    for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => {
        if (shuttingDown) return;
        shuttingDown = true;
        const timeout = setTimeout(() => process.exit(0), 18000);
        timeout.unref();
        backend.close().then(() => process.exit(0), () => process.exit(0));
    });
}

module.exports = { createBackend: createBackend, lampaURL: lampaURL, documentOf: documentOf, engineInfo: engineInfo, backendVersion: backendVersion, OPS: OPS, EVENTS: EVENTS, main: main };
if (require.main === module) main();
