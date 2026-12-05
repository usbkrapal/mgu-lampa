'use strict';
// src/backend/server.js createBackend(): the real Channel protocol over a
// temporary Unix socket, with a fake BrowserSession, Wi-Fi broker and probe.
// Also the forked wifi_control.js client against a fake broker socket.
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), assert = require('assert');
const EventEmitter = require('events');
const { describe, it, before, after, beforeEach, afterEach } = require('./run');
const Channel = require('../src/shared/ipc_protocol');
const Server = require('../src/backend/server');
const Wifi = require('../src/backend/wifi_control');

const APP_UID = 13001;
const KEPT = ['network', 'start', 'navigate', 'tap', 'hover', 'drag', 'key', 'text', 'scroll', 'touch', 'back', 'reload', 'stopLoading', 'resize',
    'closeTab', 'mediaAction', 'mediaCapabilities', 'audioStatus', 'audioRoute', 'audioTest', 'clearBrowserData', 'locale', 'dialogState',
    'dialogReply', 'wifiStatus', 'wifiScan', 'wifiConnect', 'wifiReconnect', 'stop'];
const REMOVED = ['newTab', 'selectTab', 'clearTab', 'pageFocus', 'pagePress', 'pageLeave', 'mediaFocus', 'mediaPress', 'vaultUnlock', 'vaultList',
    'vaultSave', 'vaultFill', 'vaultRemove', 'privacyStatus', 'privacyConfigure', 'permissionStatus', 'permissionSet', 'permissionAnswer',
    'authStatus', 'authReply', 'files', 'cancelDownload', 'deleteDownload', 'cancelFileChooser', 'findText', 'clearFind', 'remoteStart',
    'remoteStop', 'remoteStatus', 'contentBlocking', 'fillStructured', 'forward', 'mediaDemo'];

function rmTree(p) {
    let st;
    try { st = fs.lstatSync(p); } catch (e) { return; }
    if (st.isDirectory()) { for (const n of fs.readdirSync(p)) rmTree(path.join(p, n)); fs.rmdirSync(p); } else fs.unlinkSync(p);
}

class FakeBrowser extends EventEmitter {
    constructor(gate) {
        super();
        this.gate = gate; this.calls = []; this.child = null; this.closing = Promise.resolve();
        const methods = ['start', 'navigate', 'tap', 'hover', 'drag', 'key', 'text', 'scroll', 'touch', 'back', 'reload', 'stopLoading', 'resize', 'closeTab',
            'mediaAction', 'mediaCapabilities', 'audioStatus', 'audioRoute', 'audioTest', 'clearBrowserData', 'setLocale', 'dialogState', 'dialogReply',
            'stop', 'permissionAnswer', 'authReply', 'cancelFileChooser', 'destroy',
            // present on the real BrowserSession, must stay unreachable
            'newTab', 'selectTab', 'vaultList', 'findText', 'fillStructured', 'forward', 'privacyStatus', 'setContentBlocking', 'focusPage'];
        for (const m of methods) {
            this[m] = function () {
                const args = Array.prototype.slice.call(arguments);
                this.calls.push([m].concat(args));
                if (m === 'stop' || m === 'destroy' || m === 'cancelFileChooser' || m === 'audioStatus' || m === 'dialogState') return { m: m };
                return Promise.resolve({ m: m });
            };
        }
    }
    lampaLocale(locale) { this.calls.push(['lampaLocale', locale]); return { language: locale.slice(0, 2) }; }
    names() { return this.calls.map(c => c[0]); }
}

function harness(opts) {
    const o = opts || {};
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lampa-be-'));
    const sock = path.join(dir, 'b.sock');
    const wifiCalls = [];
    const peer = { uid: APP_UID };
    let browser;
    const backend = Server.createBackend({
        createBrowser: g => { browser = new FakeBrowser(g.gate); return browser; },
        wifi: msg => { wifiCalls.push(JSON.parse(JSON.stringify(msg))); return o.wifi ? o.wifi(msg) : Promise.resolve({ op: msg.op }); },
        networkProbe: () => Promise.resolve({ dns: true, https: true }),
        peerUid: () => { if (peer.uid === 'throw') throw new Error('no peer'); return peer.uid; },
        appUid: APP_UID,
        files: { serviceState: path.join(dir, 'service-state.json'), networkProbe: path.join(dir, 'network-status.json'), uplinkStatus: path.join(dir, 'uplink.json') },
        version: '0.1.0',
        engine: { root: '/var/opt/mgu-browser-engine/versions/0.1.0/engine', version: '0.1.0' },
        uplinkPollMs: 0,
        log: () => {}
    });
    return {
        dir: dir, sock: sock, backend: backend, wifiCalls: wifiCalls, peer: peer, get browser() { return browser; },
        listen() { return new Promise(r => backend.server.listen(sock, r)); },
        close() { return backend.close().then(() => rmTree(dir)); }
    };
}

function client(sock) {
    return new Promise((resolve, reject) => {
        const socket = net.createConnection(sock);
        const ch = new Channel(socket), inbox = [], waiters = [];
        let closed = false, id = 0;
        ch.on('json', m => { inbox.push(m); flush(); });
        ch.on('closed', () => { closed = true; flush(); });
        function flush() {
            for (let i = 0; i < waiters.length; i++) {
                const w = waiters[i], at = inbox.findIndex(w.pred);
                if (at >= 0) { waiters.splice(i--, 1); w.resolve(inbox.splice(at, 1)[0]); }
                else if (closed) { waiters.splice(i--, 1); w.reject(new Error('closed')); }
            }
        }
        const api = {
            ch: ch, socket: socket, inbox: inbox, get closed() { return closed; },
            next(pred, ms) {
                return new Promise((res, rej) => {
                    const w = { pred: pred, resolve: res, reject: rej };
                    waiters.push(w); flush();
                    setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); rej(new Error('timeout')); } }, ms || 1000);
                });
            },
            request(op, fields) {
                const m = Object.assign({ id: ++id, op: op }, fields || {});
                ch.json(m);
                return api.next(r => r.id === m.id);
            },
            waitClosed(ms) { return new Promise((res, rej) => { if (closed) return res(); ch.on('closed', res); setTimeout(() => rej(new Error('still open')), ms || 1000); }); },
            end() { socket.destroy(); }
        };
        socket.on('connect', () => resolve(api));
        socket.on('error', reject);
    });
}

describe('server.js module', () => {
    it('loads without side effects and exposes the Lampa op set', () => {
        assert.strictEqual(typeof Server.createBackend, 'function');
        assert.deepStrictEqual(Server.OPS.slice().sort(), KEPT.concat(['wifiForget', 'capabilities']).sort());
        for (const op of REMOVED) assert.ok(Server.OPS.indexOf(op) < 0, op);
        assert.deepStrictEqual(Server.EVENTS, ['started', 'blocked', 'fault', 'version', 'navigation', 'navigationState', 'loading', 'input', 'tabs', 'media', 'dialog', 'viewport', 'lampa']);
        assert.ok(!/require\('\.\/remote_control'\)/.test(fs.readFileSync(require.resolve('../src/backend/server'), 'utf8')), 'no remote_control require');
    });
    it('lampaURL allows only the Lampa server and its mirror (DECISIONS #9)', () => {
        const ok = ['http://lampa.mx/', 'http://lampa.mx', 'http://lampa.mx/?card=123&media=movie&source=tmdb', 'http://lampa.mx/#x',
            'https://yumata.github.io/lampa/', 'https://yumata.github.io/lampa', 'https://yumata.github.io/lampa/index.html?x=1'];
        const bad = ['https://lampa.mx/', 'http://www.lampa.mx/', 'http://lampa.mx.evil.com/', 'http://evil.com/?http://lampa.mx/',
            'http://user:pw@lampa.mx/', 'http://lampa.mx:8080/', 'https://yumata.github.io/', 'https://yumata.github.io/lampa-evil/',
            'http://yumata.github.io/lampa/', 'javascript:alert(1)', 'file:///etc/passwd', 'about:blank', '', null, 5, 'lampa.mx'];
        for (const u of ok) assert.strictEqual(Server.lampaURL(u), true, u);
        for (const u of bad) assert.strictEqual(Server.lampaURL(u), false, String(u));
    });
    it('engineInfo reads the engine version from the versioned path', () => {
        assert.deepStrictEqual(Server.engineInfo('/var/opt/mgu-browser-engine/versions/0.1.0/engine'), { root: '/var/opt/mgu-browser-engine/versions/0.1.0/engine', version: '0.1.0' });
        assert.deepStrictEqual(Server.engineInfo(''), { root: '', version: null });
        assert.ok(/^\d+\.\d+\.\d+/.test(Server.backendVersion()));
    });
});

describe('backend connection and ops', () => {
    let h, c;
    beforeEach(async () => { h = harness(); await h.listen(); c = await client(h.sock); await c.next(m => m.event === 'ready'); });
    afterEach(async () => { if (c) c.end(); await h.close(); });

    it('rejects a second frontend and a foreign uid', async () => {
        const second = await client(h.sock);
        await second.waitClosed();
        h.peer.uid = 999;
        c.end(); await new Promise(r => setTimeout(r, 50));
        const foreign = await client(h.sock);
        await foreign.waitClosed();
        h.peer.uid = 'throw';
        const unknown = await client(h.sock);
        await unknown.waitClosed();
    });
    it('dispatches every kept op to the browser with its arguments', async () => {
        const cases = [
            ['tap', { x: 1, y: 2, options: { button: 'left' } }, ['tap', 1, 2, { button: 'left' }]],
            ['hover', { x: 3, y: 4, modifiers: { shift: true } }, ['hover', 3, 4, { shift: true }]],
            ['drag', { points: [{ x: 1, y: 1 }, { x: 2, y: 2 }] }, ['drag', [{ x: 1, y: 1 }, { x: 2, y: 2 }], undefined]],
            ['key', { key: 'ArrowDown' + 'x'.repeat(40) }, ['key', ('ArrowDown' + 'x'.repeat(40)).slice(0, 30), false]],
            ['key', { key: 'Escape', modifiers: { alt: true } }, ['key', 'Escape', { alt: true }]],
            ['text', { text: 'abc' }, ['text', 'abc', undefined]],
            ['scroll', { delta: 120, options: { x: 5 } }, ['scroll', 120, { x: 5 }]],
            ['touch', { phase: 'move', x: 5, y: 6 }, ['touch', 'move', 5, 6]],
            ['back', {}, ['back']], ['reload', {}, ['reload']], ['stopLoading', {}, ['stopLoading']],
            ['resize', { width: 1280, height: 480, zoom: 100 }, ['resize', 1280, 480, 100]],
            ['closeTab', { tabId: 'tab-2' }, ['closeTab', 'tab-2']],
            ['mediaAction', { action: 'pause' }, ['mediaAction', 'pause']],
            ['mediaCapabilities', {}, ['mediaCapabilities']], ['audioStatus', {}, ['audioStatus']],
            ['audioRoute', { enabled: true }, ['audioRoute', true]], ['audioTest', {}, ['audioTest']],
            ['clearBrowserData', { kind: 'sites' }, ['clearBrowserData', 'sites']],
            ['dialogState', {}, ['dialogState']], ['dialogReply', { dialogId: 'd1', accept: true, promptText: 'x' }, ['dialogReply', 'd1', true, 'x']]
        ];
        for (const tc of cases) {
            h.browser.calls.length = 0;
            const r = await c.request(tc[0], tc[1]);
            assert.ok(!r.error, tc[0] + ': ' + r.error);
            assert.deepStrictEqual(h.browser.calls[0], tc[2], tc[0]);
        }
        const r = await c.request('network');
        assert.deepStrictEqual(r.result, { dns: true, https: true });
        const s = await c.request('stop');
        assert.deepStrictEqual(s.result, {});
        assert.deepStrictEqual(h.browser.calls[h.browser.calls.length - 1], ['stop', 'Browser closed']);
    });
    it('answers removed and unknown ops with an error and never touches the browser', async () => {
        h.browser.calls.length = 0;
        for (const op of REMOVED.concat(['', 'constructor', '__proto__'])) {
            const r = await c.request(op, { url: 'http://lampa.mx/', password: 'secret' });
            assert.strictEqual(r.error, 'Unknown backend operation', op);
        }
        assert.deepStrictEqual(h.browser.calls, []);
    });
    it('start/navigate open only the Lampa sites and sanitise start options', async () => {
        let r = await c.request('start', { url: 'http://lampa.mx/', options: { restore: true, evil: 1 } });
        assert.ok(!r.error);
        assert.deepStrictEqual(h.browser.calls.pop(), ['start', 'http://lampa.mx/', { restore: true }]);
        r = await c.request('start', { url: 'https://yumata.github.io/lampa/', options: { restore: 'yes' } });
        assert.deepStrictEqual(h.browser.calls.pop(), ['start', 'https://yumata.github.io/lampa/', undefined]);
        r = await c.request('navigate', { url: 'http://lampa.mx/?card=1' });
        assert.deepStrictEqual(h.browser.calls.pop(), ['navigate', 'http://lampa.mx/?card=1']);
        h.browser.calls.length = 0;
        for (const op of ['start', 'navigate']) {
            for (const url of ['https://example.com/', 'http://lampa.mx.evil.com/', undefined, 'https://yumata.github.io/']) {
                r = await c.request(op, { url: url });
                assert.ok(/Only the Lampa server/.test(r.error), op + ' ' + url);
            }
        }
        assert.deepStrictEqual(h.browser.calls, []);
    });
    it('locale seeds the Lampa language and the browser locale', async () => {
        const r = await c.request('locale', { locale: 'ru-RU' });
        assert.deepStrictEqual(r.result, { language: 'ru' });
        assert.deepStrictEqual(h.browser.calls.slice(-2), [['lampaLocale', 'ru-RU'], ['setLocale', 'ru-RU']]);
    });
    it('forwards the Wi-Fi ops to the broker; the password is not kept', async () => {
        await c.request('wifiStatus'); await c.request('wifiScan'); await c.request('wifiReconnect');
        const r = await c.request('wifiConnect', { ssid: 'Home', password: 'secret123', extra: 1 });
        assert.deepStrictEqual(r.result, { op: 'connect' });
        assert.ok(JSON.stringify(r).indexOf('secret123') < 0);
        await c.request('wifiForget', { ssid: 'Home' });
        assert.deepStrictEqual(h.wifiCalls, [{ op: 'status' }, { op: 'scan' }, { op: 'reconnect' },
            { op: 'connect', ssid: 'Home', password: 'secret123' }, { op: 'forget', ssid: 'Home' }]);
    });
    it('forwards events, resets frames on navigation and drops browser-only events', async () => {
        h.browser.emit('lampa', { type: 'root-back' });
        h.browser.emit('fault', new Error('boom'));
        h.browser.emit('files', { secret: 1 });
        h.browser.emit('find', {});
        h.browser.emit('navigation', 'http://lampa.mx/');
        assert.deepStrictEqual((await c.next(m => m.event === 'lampa')).value, { type: 'root-back' });
        assert.strictEqual((await c.next(m => m.event === 'fault')).value, 'boom');
        assert.strictEqual((await c.next(m => m.event === 'navigation')).value, 'http://lampa.mx/');
        assert.ok(!c.inbox.some(m => m.event === 'files' || m.event === 'find'));
    });
    it('a same-document URL change keeps the delta stream; a new document or a block forces a full frame', () => {
        assert.strictEqual(Server.documentOf('http://lampa.mx/?card=1&media=movie'), 'http://lampa.mx/');
        assert.strictEqual(Server.documentOf('https://yumata.github.io/lampa/#a?b'), 'https://yumata.github.io/lampa/');
        assert.strictEqual(Server.documentOf(null), '');
    });
    it('declines permission prompts, HTTP auth and file choosers (no UI in Lampa)', async () => {
        h.browser.emit('permission', { id: 'p1', state: 'requested' });
        h.browser.emit('permission', { id: 'p1', state: 'resolved' });
        h.browser.emit('auth', { id: 'a1', busy: false });
        h.browser.emit('auth', null);
        h.browser.emit('fileChooser', { id: 'f1' });
        h.browser.emit('fileChooser', null);
        assert.deepStrictEqual(h.browser.calls.filter(x => ['permissionAnswer', 'authReply', 'cancelFileChooser'].indexOf(x[0]) >= 0),
            [['permissionAnswer', 'p1', 'denied'], ['authReply', 'a1', { cancel: true }], ['cancelFileChooser', 'f1']]);
    });
    it('state heartbeat opens the gate; silence closes it and stops the browser', async () => {
        assert.strictEqual(h.backend.gate.check().allowed, false);
        c.ch.json({ op: 'state', allowed: true, generation: 7, frames: 2 });
        await new Promise(r => setTimeout(r, 50));
        assert.strictEqual(h.backend.gate.check().allowed, true);
        assert.strictEqual(JSON.parse(fs.readFileSync(path.join(h.dir, 'service-state.json'), 'utf8')).generation, 7);
        await new Promise(r => setTimeout(r, 1700));
        assert.strictEqual(h.backend.gate.check().allowed, false);
        assert.ok(h.browser.calls.some(x => x[0] === 'stop' && x[1] === 'Frontend does not respond'));
    });
    it('destroys the connection on malformed messages', async () => {
        for (const bad of [{ op: 'state', allowed: 'yes', generation: 1 }, { op: 'tap' }, [1, 2], { op: 'state', allowed: true, generation: -1 }, 'x']) {
            c.ch.json(bad);
            await c.waitClosed();
            await new Promise(r => setTimeout(r, 20));
            c = await client(h.sock);
            await c.next(m => m.event === 'ready');
        }
        c.ch.send(2, Buffer.alloc(4));
        await c.waitClosed();
    });
    it('stops the browser when the frontend disconnects', async () => {
        c.end();
        await new Promise(r => setTimeout(r, 50));
        assert.ok(h.browser.calls.some(x => x[0] === 'stop' && x[1] === 'Frontend disconnected'));
        assert.strictEqual(h.backend.owner, null);
    });
});

describe('capabilities op', () => {
    async function caps(wifi) {
        const h = harness({ wifi: wifi });
        await h.listen();
        const c = await client(h.sock);
        await c.next(m => m.event === 'ready');
        h.browser.emit('version', 'Chrome/156.0.0.0');
        const r = await c.request('capabilities');
        c.end(); await h.close();
        return r.result;
    }
    it('reports forget from the broker capabilities op, plus versions', async () => {
        const r = await caps(m => Promise.resolve(m.op === 'capabilities' ? { forget: true, openNetworks: true, uplinkVersion: '0.7.3' } : {}));
        assert.strictEqual(r.forget, true);
        assert.deepStrictEqual(r.wifi, { openNetworks: true, uplinkVersion: '0.7.3' });
        assert.strictEqual(r.version, '0.1.0');
        assert.deepStrictEqual(r.engine, { root: '/var/opt/mgu-browser-engine/versions/0.1.0/engine', version: '0.1.0', product: 'Chrome/156.0.0.0' });
        assert.ok(r.ops.indexOf('wifiForget') >= 0);
    });
    it('falls back to status.capabilities, and to false when the broker is down', async () => {
        assert.strictEqual((await caps(m => m.op === 'capabilities' ? Promise.reject(new Error('Unknown op')) : Promise.resolve({ capabilities: { forget: true } }))).forget, true);
        assert.strictEqual((await caps(() => Promise.reject(new Error('down')))).forget, false);
        assert.strictEqual((await caps(() => Promise.resolve({ forget: 'yes' }))).forget, false);
    });
});

describe('wifi_control client (fork)', () => {
    let dir, sock, server, received, reply;
    before(done => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lampa-wifi-'));
        sock = path.join(dir, 'w.sock');
        server = net.createServer(s => {
            let text = '';
            s.on('data', d => {
                text += d;
                if (text.indexOf('\n') < 0) return;
                received.push(text);
                const r = reply(JSON.parse(text));
                if (r === 'hang') return;
                if (r === 'close') { s.end(); return; }
                s.end(typeof r === 'string' ? r : JSON.stringify(r) + '\n');
            });
        });
        server.listen(sock, done);
    });
    after(done => { server.close(() => { rmTree(dir); done(); }); });
    beforeEach(() => { received = []; reply = m => ({ result: { op: m.op } }); });

    it('defaults to the broker socket from identity.json', () => {
        assert.strictEqual(require('../src/backend/lampa_identity').identity().wifiSocket, '/run/mgu-lampa-wifi/control.sock');
        assert.strictEqual(typeof Wifi, 'function');
        assert.deepStrictEqual(Wifi.OPS, ['status', 'scan', 'connect', 'reconnect', 'forget', 'capabilities']);
    });
    it('sends one JSON line and resolves the result; nulls the password', async () => {
        const req = Wifi.create(sock);
        const msg = { op: 'connect', ssid: 'Home', password: 'secret123' };
        assert.deepStrictEqual(await req(msg), { op: 'connect' });
        assert.strictEqual(msg.password, null);
        assert.deepStrictEqual(JSON.parse(received[0]), { op: 'connect', ssid: 'Home', password: 'secret123' });
        assert.ok(/\n$/.test(received[0]));
        assert.deepStrictEqual(await req({ op: 'forget', ssid: 'Home' }), { op: 'forget' });
    });
    it('turns {error} into a rejection and validates ops and SSIDs locally', async () => {
        const req = Wifi.create(sock);
        reply = () => ({ error: 'Wrong password' });
        let e = null;
        try { await req({ op: 'status' }); } catch (x) { e = x; }
        assert.strictEqual(e && e.message, 'Wrong password');
        for (const bad of [{ op: 'shell' }, { op: 'forget' }, { op: 'forget', ssid: '' }, { op: 'connect', ssid: 'я'.repeat(17), password: 'x' }]) {
            e = null;
            try { await req(bad); } catch (x) { e = x; }
            assert.ok(e, JSON.stringify(bad));
        }
        assert.strictEqual(received.length, 1, 'invalid requests never reach the broker');
    });
    it('rejects invalid replies, early close, timeouts and a missing broker', async () => {
        const req = Wifi.create(sock, { timeouts: { status: 200 } });
        const fails = async () => { try { await req({ op: 'status' }); } catch (e) { return e.message; } return null; };
        reply = () => 'not json\n';
        assert.strictEqual(await fails(), 'Invalid Wi-Fi reply');
        reply = () => 'close';
        assert.strictEqual(await fails(), 'Wi-Fi service closed the request');
        reply = () => 'hang';
        assert.strictEqual(await fails(), 'Wi-Fi service does not respond');
        const missing = Wifi.create(path.join(dir, 'missing.sock'));
        let e = null;
        try { await missing({ op: 'status' }); } catch (x) { e = x; }
        assert.strictEqual(e && e.message, 'Wi-Fi service is not installed or not running');
    });
});
