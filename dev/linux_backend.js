#!/usr/bin/env node
'use strict';
// Laptop/Docker-only backend with real Chromium (ARCHITECTURE §8).
// Fork of mgu-browser dev/backend.js (MIT, Copyright (c) 2026 Leon Pllana and
// contributors). It runs the production op handling (src/backend/server.js
// createBackend) and BrowserSession; only the environment differs:
// - the peer is the current user (Unix socket) or anyone who can reach the
//   TCP port (MGU_LAMPA_TCP, for a macOS frontend talking to Docker);
// - Wi-Fi is stubbed (supported:false), the network probe reports the laptop;
// - native addons are built from native/*.c when gcc + Node headers exist.
//
// Environment:
//   MGU_EMULATOR_MODE=1          required
//   MGU_LAMPA_DATA               work dir (default <repo>/.dev/linux-backend)
//   MGU_LAMPA_SOCKET             Unix socket (default <data>/backend.sock)
//   MGU_LAMPA_TCP=host:port      listen on TCP instead (e.g. 0.0.0.0:7391 in Docker)
//   MGU_CHROMIUM                 Chromium binary (default /usr/bin/chromium); with
//                                mgu-browser-engine, CHROME_DEVEL_SANDBOX and
//                                FONTCONFIG_FILE default to its chrome-sandbox/fonts.conf
//   MGU_LAMPA_NATIVE=0           do not try to build peer_uid.node / jpeg_frame.node
const fs = require('fs'), path = require('path'), cp = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const E = process.env;

function mkdirs(p, mode) { if (!fs.existsSync(p)) { mkdirs(path.dirname(p), mode); fs.mkdirSync(p, mode); } }

// Copies src/backend + src/shared into <data>/backend so the backend's
// `require('./jpeg_frame.node')` and `./ipc_protocol` resolve as on the car.
function stage(data) {
    const dir = path.join(data, 'backend');
    mkdirs(dir, 0o700);
    for (const name of fs.readdirSync(path.join(ROOT, 'src/backend'))) {
        if (/\.(js|json)$/.test(name) && name !== 'VENDOR.json') fs.copyFileSync(path.join(ROOT, 'src/backend', name), path.join(dir, name));
    }
    for (const name of ['ipc_protocol.js', 'identity.json']) fs.copyFileSync(path.join(ROOT, 'src/shared', name), path.join(dir, name));
    return dir;
}

function nodeHeaders() {
    const candidates = [path.join(path.dirname(process.execPath), '..', 'include', 'node'), '/usr/include/node', '/usr/local/include/node'];
    return candidates.find(d => fs.existsSync(path.join(d, 'node_api.h'))) || null;
}

function buildNative(dir) {
    if (E.MGU_LAMPA_NATIVE === '0') return;
    const include = nodeHeaders();
    const addons = [['peer_uid', []], ['jpeg_frame', ['-ljpeg']]];
    for (const pair of addons) {
        const name = pair[0], source = path.join(ROOT, 'native', name + '.c'), out = path.join(dir, name + '.node');
        if (fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(source).mtimeMs) continue;
        if (!include || !fs.existsSync(source)) { console.error('[linux_backend] cannot build ' + name + '.node (need native/' + name + '.c and Node headers)'); continue; }
        try {
            cp.execFileSync('gcc', ['-O2', '-shared', '-fPIC', '-I' + include, source, '-o', out].concat(pair[1]), { stdio: 'inherit' });
            console.log('[linux_backend] built ' + name + '.node');
        } catch (e) { console.error('[linux_backend] ' + name + '.node build failed: ' + e.message); }
    }
}

// mgu-browser-engine ships chrome-sandbox and fonts.conf next to its chromium
// binary; Chromium needs both (setuid sandbox fallback, bundled fonts). An
// explicit environment variable wins.
function engineEnv(binary, data) {
    const env = { HOME: E.HOME || data }, dir = path.dirname(binary);
    const sandbox = path.join(dir, 'chrome-sandbox'), fonts = path.join(dir, 'fonts.conf');
    if (!E.CHROME_DEVEL_SANDBOX && fs.existsSync(sandbox)) env.CHROME_DEVEL_SANDBOX = sandbox;
    if (!E.FONTCONFIG_FILE && fs.existsSync(fonts)) env.FONTCONFIG_FILE = fonts;
    return env;
}

function repoVersion() {
    try { const v = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version; return typeof v === 'string' ? v : null; } catch (e) { return null; }
}

const wifiStub = message => {
    switch (message && message.op) {
        case 'status': return Promise.resolve({ supported: false, mode: 'laptop', connected: null, message: 'The emulator uses the laptop network.' });
        case 'scan': return Promise.resolve({ supported: false, networks: [], message: 'No head-unit Wi-Fi in the emulator.' });
        case 'capabilities': return Promise.resolve({ forget: false });
        default: return Promise.reject(new Error('Wi-Fi is only available on the head unit'));
    }
};

function main() {
    if (E.MGU_EMULATOR_MODE !== '1' || process.platform !== 'linux' || process.getuid() === 0) throw new Error('Unprivileged Linux emulator required (MGU_EMULATOR_MODE=1, not root)');
    const data = path.resolve(E.MGU_LAMPA_DATA || path.join(ROOT, '.dev', 'linux-backend'));
    mkdirs(data, 0o700);
    const dir = stage(data);
    buildNative(dir);
    const Server = require(path.join(dir, 'server.js'));
    const Browser = require(path.join(dir, 'browser_session.js'));
    const { SecureBrowserData } = require(path.join(dir, 'secure_browser_data.js'));
    let peer = null;
    try { peer = require(path.join(dir, 'peer_uid.node')); } catch (e) { peer = null; }
    const tcp = E.MGU_LAMPA_TCP ? /^(.*):(\d+)$/.exec(E.MGU_LAMPA_TCP) : null;
    if (E.MGU_LAMPA_TCP && !tcp) throw new Error('MGU_LAMPA_TCP must be host:port');
    const uid = process.getuid();
    const files = {
        serviceState: path.join(data, 'service-state.json'), renderPerformance: path.join(data, 'render-performance.json'),
        pageDiagnostic: path.join(data, 'page-diagnostic.json'), engineDiagnostic: path.join(data, 'engine-diagnostic.log'),
        networkProbe: path.join(data, 'network-status.json'), uplinkStatus: path.join(data, 'uplink-status.json')
    };
    const backend = Server.createBackend({
        createBrowser: g => new Browser({ gate: g.gate, frameReady: g.frameReady, mediaDisabled: false, binary: E.MGU_CHROMIUM || '/usr/bin/chromium',
            profileRoot: path.join(data, 'profiles'), fileRoot: path.join(data, 'files'), profileStore: new SecureBrowserData(path.join(data, 'protected'), null),
            viewport: { width: 1280, height: 480 }, env: engineEnv(E.MGU_CHROMIUM || '/usr/bin/chromium', data) }),
        wifi: wifiStub,
        networkProbe: () => Promise.resolve({ https: true, dns: true, laptop: true }),
        // TCP has no peer credentials; Unix sockets check the uid when the
        // addon is available and are mode 0600 either way.
        peerUid: socket => tcp || !peer ? uid : peer.peerUid(socket._handle.fd),
        appUid: uid,
        files: files,
        // the staged copy has no package.json next to it: take the repo's version
        version: repoVersion() || Server.backendVersion(),
        engine: { root: E.MGU_CHROMIUM || '/usr/bin/chromium', version: null },
        uplinkPollMs: 0
    });
    backend.browser.on('started', () => console.log('[linux_backend] Chromium started'));
    backend.browser.on('lampa', v => console.log('[linux_backend] lampa ' + JSON.stringify(v)));
    let socketPath = null;
    if (tcp) {
        if (tcp[1] !== '127.0.0.1' && tcp[1] !== 'localhost') console.warn('[linux_backend] listening on ' + E.MGU_LAMPA_TCP + ' without peer checks; keep it inside Docker');
        backend.server.listen(Number(tcp[2]), tcp[1], () => { backend.status(); console.log('[linux_backend] ready on tcp ' + E.MGU_LAMPA_TCP); backend.probe(); });
    } else {
        socketPath = path.resolve(E.MGU_LAMPA_SOCKET || path.join(data, 'backend.sock'));
        try { fs.unlinkSync(socketPath); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        backend.server.listen(socketPath, () => { fs.chmodSync(socketPath, 0o600); backend.status(); console.log('[linux_backend] ready on ' + socketPath + (peer ? '' : ' (no peer_uid.node: owner-only socket)')); backend.probe(); });
    }
    let shutting = false;
    const shutdown = () => {
        if (shutting) return;
        shutting = true;
        const finish = () => { if (socketPath) { try { fs.unlinkSync(socketPath); } catch (e) {} } process.exit(0); };
        setTimeout(finish, 15000).unref();
        backend.close().then(finish, finish);
    };
    for (const s of ['SIGINT', 'SIGTERM']) process.on(s, shutdown);
}

if (require.main === module) main();
module.exports = { main: main, stage: stage, wifiStub: wifiStub, engineEnv: engineEnv };
