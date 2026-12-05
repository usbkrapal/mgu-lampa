'use strict';
// lampa_client.js - the app's connection to the mgu-lampa backend (ARCHITECTURE §2, §8).
// Fork of mgu-browser src/browser_client.js (MIT, Copyright (c) 2026 Leon Pllana and
// contributors; see THIRD_PARTY_NOTICES.md). Kept: the socket with 2 s reconnect, the 300 ms
// `state` heartbeat (frames:2), row-band patching into one persistent surface, keyframe
// requests (at most every 500 ms), request() with timeouts and the coalescing touch scroll.
// Removed: tabs, vault, privacy, remote, find and the page-focus controller (the frontend
// sends real keys through key_queue.js instead). Added: key(), wifiForget(), capabilities(),
// the 'lampa' event (page bootstrap hints) and the emulator TCP switch.
//
//   const client = new LampaClient({gate, socketPath?, tcp?, env?});
// Target: options.tcp {host, port} | options.socketPath | in the emulator (MGU_EMULATOR_MODE=1)
// MGU_LAMPA_TCP=host:port, then MGU_LAMPA_SOCKET | identity.json backendSocket.
//
// Events:
//   connection(bool)        the socket is up / down
//   ready                   the backend accepted us ({event:'ready'})
//   frame {width, height, rgba, dirty:{y, rows}}
//   started, blocked(reason), fault(Error), version(str), navigation(url), navigationState({url,title,canBack}),
//   loading(bool), input, tabs([{id,url,title,loading,active,popup}]), media({playing,audible,paused,fullscreen,...}),
//   dialog, viewport({width,height,zoom}), network({dns,https,status,error}), lampa({type,...})
//   cancel                  queued input is stale now (a new document, blocked, generation or viewport change)
//   diagnostic(text)        socket errors (for the log)
// Properties: connected, child (a Lampa page is running), generation, viewport, lastError.

const net = require('net'), EventEmitter = require('events');

let Channel;
try { Channel = require('./ipc_protocol'); } catch (e) { Channel = require('../shared/ipc_protocol'); }

let identity;
try { identity = require('./identity.json'); } catch (e) { identity = require('../shared/identity.json'); }

const LONG = ['start', 'navigate', 'wifiScan', 'wifiConnect', 'wifiReconnect', 'wifiForget', 'clearBrowserData'];
// 'navigation' cancels only when the document changes (see receive()): Lampa pushes a
// new URL on every activity/select change, and knob turns made right after Enter must
// still reach the page.
const CANCEL_EVENTS = ['ready', 'blocked'];
function documentOf(value) { return String(value || '').replace(/[?#][\s\S]*$/, ''); }

// Where to connect. Exported for tests.
function target(options, env) {
    options = options || {};
    env = env || process.env;
    const emu = env.MGU_EMULATOR_MODE === '1';
    if (options.tcp) return { host: options.tcp.host, port: options.tcp.port };
    if (options.socketPath) return { path: options.socketPath };
    if (emu && env.MGU_LAMPA_TCP) {
        const m = /^\[?([^\]]*?)\]?:([0-9]{1,5})$/.exec(String(env.MGU_LAMPA_TCP));
        if (m && Number(m[2]) > 0 && Number(m[2]) < 65536) return { host: m[1] || '127.0.0.1', port: Number(m[2]) };
    }
    return { path: (emu && env.MGU_LAMPA_SOCKET) || identity.backendSocket };
}

class LampaClient extends EventEmitter {
    constructor(options) {
        super();
        options = options || {};
        this.gate = options.gate;
        this.channel = null; this.child = null; this.pending = new Map(); this.next = 0; this.generation = 1; this.lastAllowed = false;
        this.connected = false; this.closed = false; this.viewport = null; this.surface = null; this.lastError = ''; this.document = null;
        this.target = target(options, options.env);
        this.retryMs = options.retryMs || 2000;
        this.explain = typeof options.explain === 'function' ? options.explain : () => '';
        this.on('error', () => {});      // never throw from an 'error' emit
        this.connect();
        this.timer = setInterval(() => this.state(), options.heartbeatMs || 300);
        this.gate.onBlock = reason => { this.cancelInput(); this.generation++; this.child = null; this.emit('blocked', reason); this.state(); };
    }
    connect() {
        const socket = this.target.path ? net.createConnection(this.target.path) : net.createConnection(this.target.port, this.target.host);
        let connected = false;
        this.socket = socket;
        socket.on('error', e => { this.emit('diagnostic', 'backend connection: ' + (e.code || e.message)); });
        socket.on('connect', () => {
            connected = true; this.connected = true;
            this.cancelInput(); this.surface = null;
            this.channel = new Channel(socket);
            this.channel.on('json', m => this.receive(m));
            this.channel.on('frame', b => this.frame(b));
            this.emit('connection', true);
            this.state();
        });
        socket.once('close', () => {
            this.cancelInput(); this.channel = null; this.child = null; this.surface = null; this.viewport = null; this.connected = false; this.scrollPending = null; this.document = null;
            this.pending.forEach(p => { clearTimeout(p.timer); p.reject(new Error('backend disconnected')); });
            this.pending.clear();
            // An established backend disappearing must clear the picture and release
            // the vehicle audio route at once; first connection retries stay quiet.
            if (connected) { this.emit('connection', false); if (!this.closed) this.emit('blocked', 'backend disconnected'); }
            if (!this.closed) { this.retry = setTimeout(() => this.connect(), this.retryMs); if (this.retry.unref) this.retry.unref(); }
        });
    }
    allowed() { return !!this.gate.check().allowed; }
    state() {
        const allowed = this.allowed();
        if (allowed !== this.lastAllowed) {
            this.cancelInput(); this.generation++; this.lastAllowed = allowed;
            if (!allowed) { this.child = null; this.emit('blocked', 'not in foreground'); }
        }
        if (this.channel) this.channel.json({ op: 'state', allowed: allowed, generation: this.generation, frames: 2 });
    }
    receive(m) {
        if (!m || typeof m !== 'object') return;
        if (m.id) {
            const p = this.pending.get(m.id);
            if (p) { clearTimeout(p.timer); this.pending.delete(m.id); if (m.error) { this.lastError = String(m.error).slice(0, 200); p.reject(new Error(m.error)); } else p.resolve(m.result || {}); }
            return;
        }
        if (CANCEL_EVENTS.indexOf(m.event) >= 0) this.cancelInput();
        if (m.event === 'started' || m.event === 'blocked') this.document = null;
        if (m.event === 'navigation') {
            const doc = documentOf(m.value);
            if (doc !== this.document) { this.document = doc; this.cancelInput(); }
        }
        if (m.event === 'viewport' && m.value) {
            const v = m.value;
            if (Number.isInteger(v.width) && Number.isInteger(v.height) && v.width > 0 && v.width <= 1280 && v.height > 0 && v.height <= 720) {
                if (!this.viewport || this.viewport.width !== v.width || this.viewport.height !== v.height || this.viewport.zoom !== v.zoom) this.cancelInput();
                this.viewport = v;
            }
        }
        if (m.event === 'started') this.child = true;
        if (m.event === 'blocked') { this.child = null; this.viewport = null; this.surface = null; }
        if (m.event === 'fault') { this.lastError = String(m.value || '').slice(0, 200); this.emit('fault', new Error(this.lastError)); }
        else if (typeof m.event === 'string' && m.event) this.emit(m.event, m.value);
    }
    // Type-2 messages carry a changed row band (src/backend/frame_delta.js). The client keeps
    // one persistent surface and patches bands into it, so the renderer uploads only the
    // rows that really changed.
    frame(b) {
        if (b.length < 20 || !this.allowed() || b.readUInt32LE(0) !== this.generation) return;
        const w = b.readUInt32LE(4), h = b.readUInt32LE(8), y = b.readUInt32LE(12), rows = b.readUInt32LE(16);
        if (w > 1280 || h > 720 || !w || !h || !rows || y + rows > h || b.length !== 20 + w * rows * 4) return;
        const s = this.surface, full = y === 0 && rows === h;
        if (full) this.surface = { width: w, height: h, generation: this.generation, rgba: b.slice(20) };
        else if (!s || s.width !== w || s.height !== h || s.generation !== this.generation) { this.keyframe(); return; }
        else b.copy(s.rgba, y * w * 4, 20);
        this.emit('frame', { width: w, height: h, rgba: this.surface.rgba, dirty: { y: y, rows: rows } });
    }
    keyframe() {
        // Ask for a full picture at most every 500 ms when a band cannot be applied.
        const t = Date.now();
        if (this.channel && t - (this.lastKeyframe || 0) > 500) { this.lastKeyframe = t; this.channel.json({ op: 'keyframe' }); }
    }
    cancelInput() {
        this.scrollPending = null;
        // A finger still on the page keeps its gesture: drop the queued moves and
        // close it, so the page never sees a touch that does not end.
        if (this.touchQueue && this.touchQueue.length) this.touchQueue = this.touchQueue.filter(j => j.phase !== 'move');
        this.emit('cancel');
    }
    // Finger drag as touch events (backend op 'touch'): start, moves, end/cancel.
    // Order is kept and one event is in flight at a time; queued moves are merged
    // so the page always gets the latest finger position, never a backlog.
    touch(phase, x, y) {
        if (['start', 'move', 'end', 'cancel'].indexOf(phase) < 0) return Promise.resolve();
        if ((phase === 'start' || phase === 'move') && !(isFinite(x) && isFinite(y))) return Promise.resolve();
        const q = this.touchQueue || (this.touchQueue = []);
        const job = { phase: phase, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, channel: this.channel, generation: this.generation };
        if (phase === 'start') this.touchGesture = (this.touchGesture || 0) + 1;
        job.gesture = this.touchGesture || 0;
        const last = q[q.length - 1];
        if (phase === 'move' && last && last.phase === 'move' && last.gesture === job.gesture) q[q.length - 1] = job;
        else q.push(job);
        if (this.touching) return this.touching;
        const run = async () => {
            while (q.length) {
                const j = q.shift();
                const valid = j.channel === this.channel && j.generation === this.generation && this.allowed() && j.gesture !== this.touchDead;
                if (!valid) { if (j.phase === 'start') this.touchDead = j.gesture; continue; }
                const args = j.phase === 'end' || j.phase === 'cancel' ? { phase: j.phase } : { phase: j.phase, x: j.x, y: j.y };
                try { await this.request('touch', args); }
                catch (error) { if (j.phase === 'start') this.touchDead = j.gesture; }
            }
        };
        const work = this.touching = run().then(() => { if (this.touching === work) this.touching = null; },
            () => { if (this.touching === work) this.touching = null; });
        return work;
    }
    // Touch drags produce many small moves; send one wheel event at a time and merge the rest.
    scroll(delta, options) {
        if (!isFinite(delta)) return Promise.resolve();
        const opts = Object.assign({}, options || {}), pending = this.scrollPending;
        const key = JSON.stringify([opts.x, opts.y]);
        const clamp = v => Math.max(-1000, Math.min(1000, v));
        if (pending && pending.key === key && pending.channel === this.channel && pending.generation === this.generation) {
            pending.delta = clamp(pending.delta + delta);
            pending.options.deltaX = clamp((pending.options.deltaX || 0) + (opts.deltaX || 0));
        } else this.scrollPending = { delta: clamp(delta), options: opts, key: key, channel: this.channel, generation: this.generation };
        if (this.scrolling) return this.scrolling;
        const valid = job => job.channel === this.channel && job.generation === this.generation && this.allowed();
        const run = async () => {
            while (this.scrollPending) {
                const job = this.scrollPending; this.scrollPending = null;
                if (!valid(job)) continue;
                try { await this.request('scroll', { delta: job.delta, options: job.options }); }
                catch (error) { if (valid(job)) throw error; }
            }
        };
        const work = this.scrolling = run().then(r => { if (this.scrolling === work) this.scrolling = null; return r; },
            e => { this.scrollPending = null; if (this.scrolling === work) this.scrolling = null; throw e; });
        return work;
    }
    request(op, args) {
        if (!this.channel) return Promise.reject(new Error(this.explain() || 'backend not connected'));
        if (op !== 'stop' && !this.allowed()) return Promise.reject(new Error('not in foreground'));
        this.state();
        const id = ++this.next;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('backend timeout: ' + op)); }, LONG.indexOf(op) >= 0 ? 30000 : 15000);
            this.pending.set(id, { resolve: resolve, reject: reject, timer: timer });
            this.channel.json(Object.assign({}, args || {}, { id: id, op: op }));
        });
    }
    start(url, options) { this.cancelInput(); return this.request('start', { url: url, options: options }); }
    navigate(url) { this.cancelInput(); return this.request('navigate', { url: url }); }
    tap(x, y, options) { this.cancelInput(); return this.request('tap', { x: x, y: y, options: options }); }
    hover(x, y, modifiers) { return this.request('hover', { x: x, y: y, modifiers: modifiers }); }
    drag(points, options) { this.cancelInput(); return this.request('drag', { points: points, options: options }); }
    text(text, options) { return this.request('text', { text: text, options: options }); }
    key(key, modifiers) { return this.request('key', { key: key, modifiers: modifiers }); }
    back() { this.cancelInput(); return this.request('back'); }
    reload() { this.cancelInput(); return this.request('reload'); }
    stopLoading() { return this.request('stopLoading'); }
    resize(width, height, zoom) { this.cancelInput(); return this.request('resize', { width: width, height: height, zoom: zoom }); }
    closeTab(tabId) { return this.request('closeTab', { tabId: tabId }); }
    mediaAction(action) { return this.request('mediaAction', { action: action }); }
    setLocale(locale) { return this.request('locale', { locale: locale }); }
    network() { return this.request('network'); }
    capabilities() { return this.request('capabilities'); }
    wifiStatus() { return this.request('wifiStatus'); }
    wifiScan() { return this.request('wifiScan'); }
    wifiConnect(ssid, password) {
        const args = { ssid: ssid, password: password };
        const p = this.request('wifiConnect', args);
        args.password = null;
        return p;
    }
    wifiReconnect() { return this.request('wifiReconnect'); }
    wifiForget(ssid) { return this.request('wifiForget', { ssid: ssid }); }
    stop(reason) { this.cancelInput(); this.child = null; this.emit('blocked', reason || 'Lampa closed'); return this.request('stop').catch(() => {}); }
    destroy() {
        this.cancelInput(); this.closed = true; clearInterval(this.timer); clearTimeout(this.retry);
        if (this.channel) this.channel.socket.destroy(); else if (this.socket) this.socket.destroy();
    }
}

LampaClient.target = target;
module.exports = LampaClient;
