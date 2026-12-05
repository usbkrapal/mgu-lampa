#!/usr/bin/env node
'use strict';
// Fake mgu-lampa backend for laptop development (ARCHITECTURE §8). No
// Chromium, any OS. It speaks the real Channel protocol
// (src/shared/ipc_protocol.js: [u32 type][u32 len], 1 = JSON, 2 = RGBA band)
// on a Unix socket, sends a synthetic 1280x480 Lampa-like page as row bands
// (src/backend/frame_delta.js, the production sender), emits the same
// events as the real backend plus `lampa` bridge events, and scripts Wi-Fi.
//
//   node dev/fake_backend.js            (= npm run fake)
//   node dev/emu.js --fake              (emulator + this backend)
//
// Environment:
//   MGU_LAMPA_SOCKET  socket path (default: see defaultPaths())
//   MGU_LAMPA_STATUS  service status file (default next to the socket)
//   FAKE_SERVICE      running (default) | preparing | starting | waiting_for_app | setup_failed |
//                     backend_launch_failed | backend_exited | stopped | missing
//                     "<state>:<seconds>" switches to running after that time (e.g. starting:5)
//   FAKE_WIFI         ok (default) | wrong-password | no-uplink | scan-empty | no-forget | offline
//   FAKE_LAMPA        ok (default) | boot-timeout | no-network
//   FAKE_SCAN_MS      scan duration (default 2500; the car needs ~9000)
//   FAKE_CONNECT_MS   join duration (default 3000)
//
// Synthetic page: a header, a menu column and a grid of cards. Arrow keys
// move the focus, Enter opens a card (full_start), Enter on "WATCH" starts the
// player (media playing + lampa player start), Escape/Backspace goes back and
// at the root emits lampa {type:'root-back'}. The menu entry "EXTERNAL" leaves
// the allowed hosts (navigation to example.com, for the off-site bar).
const fs = require('fs'), net = require('net'), os = require('os'), path = require('path');
const EventEmitter = require('events');
const Channel = require('../src/shared/ipc_protocol');
const FrameDelta = require('../src/backend/frame_delta');
const identity = require('../src/shared/identity.json');

const ROOT = path.resolve(__dirname, '..');
const VERSION = require('../package.json').version;
const SERVICE_STATES = ['preparing', 'setup_failed', 'waiting_for_app', 'starting', 'running',
    'backend_launch_failed', 'backend_exited', 'stopped', 'missing'];
const WIFI_SCENARIOS = ['ok', 'wrong-password', 'no-uplink', 'scan-empty', 'no-forget', 'offline'];
const LAMPA_SCENARIOS = ['ok', 'boot-timeout', 'no-network'];
const ALLOWED_ORIGINS = [identity.home, identity.mirror].map(u => originOf(u));

function originOf(url) {
    const m = /^(https?):\/\/([^/?#]+)/i.exec(String(url || ''));
    return m ? m[1].toLowerCase() + '://' + m[2].toLowerCase() : null;
}

// Unix socket paths are limited to ~104 bytes; the repository path may be
// longer, so fall back to a private directory under the system temp dir.
function defaultPaths(env) {
    env = env || process.env;
    let socket = env.MGU_LAMPA_SOCKET, status = env.MGU_LAMPA_STATUS;
    if (!socket) {
        const local = path.join(ROOT, '.dev', 'run', 'backend.sock');
        const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
        socket = Buffer.byteLength(local) < 100 ? local : path.join(os.tmpdir(), 'mgu-lampa-dev-' + uid, 'backend.sock');
    }
    if (!status) status = path.join(path.dirname(socket), 'status.json');
    return { socket: path.resolve(socket), status: path.resolve(status) };
}

function mkdirp(dir, mode) {
    if (fs.existsSync(dir)) return;
    mkdirp(path.dirname(dir), mode);
    try { fs.mkdirSync(dir, mode || 0o700); } catch (e) { if (e.code !== 'EEXIST') throw e; }
}

/* ------------------------------------------------------------------ */
/* Pixel drawing: RGBA buffer, rectangles and a 3x5 bitmap font.        */
/* ------------------------------------------------------------------ */
const FONT = {
    A: '010101111101101', B: '110101110101110', C: '011100100100011', D: '110101101101110', E: '111100110100111',
    F: '111100110100100', G: '011100101101011', H: '101101111101101', I: '111010010010111', J: '001001001101010',
    K: '101101110101101', L: '100100100100111', M: '101111111101101', N: '110101101101101', O: '010101101101010',
    P: '110101110100100', Q: '010101101110011', R: '110101110101101', S: '011100010001110', T: '111010010010010',
    U: '101101101101111', V: '101101101101010', W: '101101111111101', X: '101101010101101', Y: '101101010010010',
    Z: '111001010100111', 0: '111101101101111', 1: '010110010010111', 2: '110001010100111', 3: '110001010001110',
    4: '101101111001001', 5: '111100110001110', 6: '011100111101111', 7: '111001010010010', 8: '111101111101111',
    9: '111101111001110', '-': '000000111000000', '.': '000000000000010', ':': '000010000010000',
    '/': '001001010100100', '>': '100010001010100', '<': '001010100010001', '_': '000000000000111', ' ': '000000000000000'
};

function color(hex) {
    const v = parseInt(hex.slice(1), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
const C = {
    bg: color('#0d0f14'), head: color('#161a22'), menu: color('#12151c'), menuFocus: color('#2b3445'),
    card: color('#1d2330'), cardFocus: color('#36435a'), ring: color('#ffffff'), text: color('#e8edf5'),
    dim: color('#7d8798'), accent: color('#78bfff'), button: color('#263042'), black: color('#000000'),
    bar: color('#3a4150'), progress: color('#78bfff'), warn: color('#ffb020'), offsite: color('#f4f4f4'), offText: color('#333333')
};

class Painter {
    constructor(width, height) { this.width = width; this.height = height; this.rgba = Buffer.alloc(width * height * 4); }
    rect(x, y, w, h, c) {
        x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
        const x0 = Math.max(0, x), y0 = Math.max(0, y), x1 = Math.min(this.width, x + w), y1 = Math.min(this.height, y + h);
        if (x1 <= x0 || y1 <= y0) return;
        const px = Buffer.from([c[0], c[1], c[2], 255]), stride = this.width * 4;
        const row = Buffer.alloc((x1 - x0) * 4);
        for (let i = 0; i < row.length; i += 4) px.copy(row, i);
        for (let yy = y0; yy < y1; yy++) row.copy(this.rgba, yy * stride + x0 * 4);
    }
    frame(x, y, w, h, t, c) { this.rect(x, y, w, t, c); this.rect(x, y + h - t, w, t, c); this.rect(x, y, t, h, c); this.rect(x + w - t, y, t, h, c); }
    text(x, y, str, scale, c) {
        str = String(str).toUpperCase();
        for (let i = 0; i < str.length; i++) {
            const g = FONT[str[i]] || FONT[' '];
            for (let b = 0; b < 15; b++) if (g[b] === '1') this.rect(x + (b % 3) * scale, y + Math.floor(b / 3) * scale, scale, scale, c);
            x += 4 * scale;
        }
    }
    textWidth(str, scale) { return String(str).length * 4 * scale - scale; }
}

/* ------------------------------------------------------------------ */
/* The synthetic Lampa: a pure state machine + renderer.               */
/* ------------------------------------------------------------------ */
const MENU = ['HOME', 'MOVIES', 'SERIES', 'SETTINGS', 'EXTERNAL'];
const GRID_ROWS = 6, GRID_COLS = 5, HEAD_H = 40, MENU_W = 200, ROW_H = 100;
const OFFSITE_URL = 'https://example.com/';

class FakeLampa extends EventEmitter {
    constructor() { super(); this.reset(); }
    reset() {
        this.screen = 'main';     // main | full | player | offsite
        this.area = 'grid';       // main: menu | grid
        this.menu = 0; this.row = 0; this.col = 0; this.top = 0;
        this.button = 0;          // full: 0 WATCH, 1 TRAILER
        this.playing = false; this.position = 0; this.controllerName = '';
        this.width = 1280; this.height = 480;
    }
    // Emits lampa events; returns a list of side effects for the backend.
    controller() {
        let name = 'content';
        if (this.screen === 'main') name = this.area === 'menu' ? 'menu' : 'items_line';
        else if (this.screen === 'full') name = 'full_start';
        else if (this.screen === 'player') name = 'player';
        else return;
        if (name !== this.controllerName) { this.controllerName = name; this.emit('lampa', { type: 'controller', name: name }); }
    }
    visibleRows() { return Math.max(1, Math.floor((this.height - HEAD_H - 20) / ROW_H)); }
    atRoot() { return this.screen === 'main'; }
    key(name) {
        if (this.screen === 'offsite') {
            if (name === 'Escape' || name === 'Backspace') this.navigateHome();
            return;
        }
        if (name === 'Escape' || name === 'Backspace') { this.back(true); return; }
        if (this.screen === 'main') {
            if (this.area === 'menu') {
                if (name === 'ArrowUp') this.menu = Math.max(0, this.menu - 1);
                else if (name === 'ArrowDown') this.menu = Math.min(MENU.length - 1, this.menu + 1);
                else if (name === 'ArrowRight') this.area = 'grid';
                else if (name === 'Enter') this.activateMenu();
            } else {
                if (name === 'ArrowLeft') { if (this.col === 0) this.area = 'menu'; else this.col--; }
                else if (name === 'ArrowRight') this.col = Math.min(GRID_COLS - 1, this.col + 1);
                else if (name === 'ArrowUp') this.row = Math.max(0, this.row - 1);
                else if (name === 'ArrowDown') this.row = Math.min(GRID_ROWS - 1, this.row + 1);
                else if (name === 'Enter') { this.screen = 'full'; this.button = 0; }
                this.scrollToFocus();
            }
        } else if (this.screen === 'full') {
            if (name === 'ArrowLeft') this.button = 0;
            else if (name === 'ArrowRight') this.button = 1;
            else if (name === 'Enter') this.startPlayer();
        } else if (this.screen === 'player') {
            if (name === 'Enter') this.setPlaying(!this.playing);
            else if (name === 'ArrowRight') { this.position = Math.min(5400, this.position + 10); this.emit('changed'); }
            else if (name === 'ArrowLeft') { this.position = Math.max(0, this.position - 10); this.emit('changed'); }
        }
        this.controller();
        this.emit('changed');
    }
    // fromKey: Escape at the root is swallowed and reported (the bootstrap's job on the real page).
    back(fromKey) {
        if (this.screen === 'player') { this.stopPlayer(); this.screen = 'full'; }
        else if (this.screen === 'full') this.screen = 'main';
        else if (this.screen === 'main' && this.area === 'menu' && this.menu !== 0) this.menu = 0;
        else if (this.screen === 'main' && fromKey) this.emit('lampa', { type: 'root-back' });
        this.controller();
        this.emit('changed');
    }
    activateMenu() {
        if (MENU[this.menu] === 'EXTERNAL') { this.screen = 'offsite'; this.controllerName = ''; this.emit('navigate', OFFSITE_URL); }
        else { this.area = 'grid'; this.row = 0; this.col = 0; this.top = 0; }
    }
    navigateHome() { this.screen = 'main'; this.area = 'menu'; this.emit('navigate', null); this.controller(); this.emit('changed'); }
    scrollToFocus() {
        const n = this.visibleRows();
        if (this.row < this.top) this.top = this.row;
        if (this.row >= this.top + n) this.top = this.row - n + 1;
    }
    scroll(delta) {
        if (this.screen !== 'main' || !delta) return;
        this.area = 'grid';
        this.row = Math.max(0, Math.min(GRID_ROWS - 1, this.row + (delta > 0 ? 1 : -1)));
        this.scrollToFocus(); this.controller(); this.emit('changed');
    }
    startPlayer() {
        this.screen = 'player'; this.position = 0;
        this.emit('lampa', { type: 'player', state: 'start' });
        this.setPlaying(true);
    }
    stopPlayer() {
        if (this.playing) this.setPlaying(false);
        this.emit('lampa', { type: 'player', state: 'destroy' });
        this.emit('media', this.media(false));
    }
    setPlaying(on) {
        if (this.screen !== 'player' || this.playing === !!on) return;
        this.playing = !!on;
        this.emit('media', this.media(true));
        this.emit('changed');
    }
    media(inPlayer) {
        return { fullscreen: !!inPlayer, playerMode: !!inPlayer, playing: !!inPlayer && this.playing, audible: !!inPlayer && this.playing,
            paused: !!inPlayer && !this.playing, webAudioRunning: 0, currentTime: inPlayer ? this.position : 0, duration: inPlayer ? 5400 : 0 };
    }
    tick(seconds) { if (this.screen === 'player' && this.playing) { this.position = Math.min(5400, this.position + seconds); return true; } return false; }
    // Hit test in CSS pixels; a tap focuses and activates like a mouse click.
    tap(x, y) {
        if (this.screen === 'offsite') { this.navigateHome(); return; }
        if (this.screen === 'player') { this.key('Enter'); return; }
        if (this.screen === 'full') {
            if (y >= 330 && y < 390 && x >= 380 && x < 740) { this.button = x < 560 ? 0 : 1; this.key('Enter'); }
            else if (y < HEAD_H) this.back(false);
            return;
        }
        if (y < HEAD_H) return;
        if (x < MENU_W) {
            const i = Math.floor((y - HEAD_H - 20) / 56);
            if (i >= 0 && i < MENU.length) { this.area = 'menu'; this.menu = i; this.key('Enter'); }
            return;
        }
        const cardW = (this.width - MENU_W - 20) / GRID_COLS;
        const col = Math.floor((x - MENU_W - 10) / cardW), row = this.top + Math.floor((y - HEAD_H - 20) / ROW_H);
        if (col >= 0 && col < GRID_COLS && row >= 0 && row < GRID_ROWS) { this.area = 'grid'; this.row = row; this.col = col; this.key('Enter'); }
    }
    render(width, height) {
        this.width = width; this.height = height;
        const p = new Painter(width, height);
        if (this.screen === 'offsite') {
            p.rect(0, 0, width, height, C.offsite);
            p.text(40, 40, 'EXAMPLE.COM - NOT LAMPA', 6, C.offText);
            p.text(40, 120, 'ESC OR TAP: BACK TO LAMPA', 4, C.offText);
            return p;
        }
        p.rect(0, 0, width, height, this.screen === 'player' ? C.black : C.bg);
        if (this.screen === 'player') { this.renderPlayer(p); return p; }
        p.rect(0, 0, width, HEAD_H, C.head);
        p.text(16, 10, 'FAKE LAMPA', 4, C.accent);
        p.text(width - 16 - p.textWidth(this.controllerName || '-', 3), 13, this.controllerName || '-', 3, C.dim);
        if (this.screen === 'main') this.renderMain(p);
        else this.renderFull(p);
        return p;
    }
    renderMain(p) {
        p.rect(0, HEAD_H, MENU_W, p.height - HEAD_H, C.menu);
        for (let i = 0; i < MENU.length; i++) {
            const y = HEAD_H + 20 + i * 56, focus = this.area === 'menu' && this.menu === i;
            if (focus) p.rect(8, y, MENU_W - 16, 48, C.menuFocus);
            p.text(24, y + 14, MENU[i], 4, focus ? C.text : C.dim);
        }
        const cardW = (p.width - MENU_W - 20) / GRID_COLS, n = this.visibleRows();
        for (let r = this.top; r < Math.min(GRID_ROWS, this.top + n); r++) {
            const y = HEAD_H + 20 + (r - this.top) * ROW_H;
            for (let c = 0; c < GRID_COLS; c++) {
                const x = MENU_W + 10 + c * cardW, focus = this.area === 'grid' && this.row === r && this.col === c;
                p.rect(x + 6, y, cardW - 12, ROW_H - 16, focus ? C.cardFocus : C.card);
                p.rect(x + 6, y, 10, ROW_H - 16, [40 + r * 30, 90 + c * 25, 200 - r * 20]);
                if (focus) p.frame(x + 2, y - 4, cardW - 4, ROW_H - 8, 4, C.ring);
                p.text(x + 26, y + 30, 'CARD ' + (r + 1) + '-' + (c + 1), 3, focus ? C.text : C.dim);
            }
        }
    }
    renderFull(p) {
        p.rect(40, HEAD_H + 30, 300, Math.min(380, p.height - HEAD_H - 60), [40 + this.row * 30, 90 + this.col * 25, 200 - this.row * 20]);
        p.text(380, HEAD_H + 40, 'MOVIE ' + (this.row + 1) + '-' + (this.col + 1), 6, C.text);
        p.text(380, HEAD_H + 110, 'SYNTHETIC CARD. NO CONTENT.', 3, C.dim);
        const labels = ['WATCH', 'TRAILER'];
        for (let i = 0; i < 2; i++) {
            const x = 380 + i * 190, focus = this.button === i;
            p.rect(x, 330, 170, 60, focus ? C.cardFocus : C.button);
            if (focus) p.frame(x - 4, 326, 178, 68, 4, C.ring);
            p.text(x + 20, 350, labels[i], 4, C.text);
        }
    }
    renderPlayer(p) {
        // Moving colour bars: one row is built, then copied down.
        const w = p.width, h = p.height, shift = Math.floor(this.position * 40) % w;
        const bars = [[200, 200, 200], [200, 200, 0], [0, 200, 200], [0, 200, 0], [200, 0, 200], [200, 0, 0], [0, 0, 200]];
        const bw = Math.ceil(w / bars.length), row = Buffer.alloc(w * 4);
        for (let x = 0; x < w; x++) {
            const c = bars[Math.floor(((x + shift) % w) / bw)];
            row[x * 4] = c[0]; row[x * 4 + 1] = c[1]; row[x * 4 + 2] = c[2]; row[x * 4 + 3] = 255;
        }
        for (let y = 40; y < h - 100; y++) row.copy(p.rgba, y * w * 4);
        p.rect(0, h - 80, w, 80, C.head);
        p.rect(40, h - 50, w - 80, 8, C.bar);
        p.rect(40, h - 50, Math.round((w - 80) * this.position / 5400), 8, C.progress);
        const t = Math.floor(this.position), label = (this.playing ? 'PLAYING ' : 'PAUSED ') +
            String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');
        p.text(40, h - 34, label, 3, this.playing ? C.text : C.warn);
    }
}

/* ------------------------------------------------------------------ */
/* Scripted Wi-Fi (shapes of network/uplink_adapter.js status/scan).    */
/* ------------------------------------------------------------------ */
const NETWORKS = [
    { ssid: 'Garage', signal: -48, secure: true },
    { ssid: 'iPhone (Анна)', signal: -58, secure: true },
    { ssid: 'Дача 5G', signal: -66, secure: true },
    { ssid: 'Free_Airport_WiFi', signal: -77, secure: false },
    { ssid: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345', signal: -84, secure: true },
    { ssid: 'Weak signal', signal: -92, secure: true }
];

class FakeWifi extends EventEmitter {
    constructor(scenario, options) {
        super();
        options = options || {};
        this.scenario = WIFI_SCENARIOS.indexOf(scenario) >= 0 ? scenario : 'ok';
        this.scanMs = options.scanMs; this.connectMs = options.connectMs;
        this.timers = [];
        this.saved = this.scenario === 'no-uplink' ? [] : ['Garage'];
        this.current = this.scenario === 'ok' || this.scenario === 'scan-empty' || this.scenario === 'no-forget' || this.scenario === 'wrong-password' ? 'Garage' : '';
        this.link = this.current ? 'online' : this.scenario === 'no-uplink' ? '' : 'idle';
        this.error = '';
    }
    get uplink() { return this.scenario === 'no-uplink' ? 'down' : this.current && this.link === 'online' ? 'online' : 'searching'; }
    get forgetSupported() { return this.scenario !== 'no-forget'; }
    network(ssid) { return NETWORKS.filter(n => n.ssid === ssid)[0] || null; }
    later(ms, fn) { const t = setTimeout(() => { this.timers.splice(this.timers.indexOf(t), 1); fn(); }, ms); this.timers.push(t); }
    status() {
        const net = this.current ? this.network(this.current) : null;
        return {
            supported: true, shared: true,
            ssid: this.current || this.saved[0] || '', saved: this.saved.length > 0,
            joining: ['connecting', 'connected', 'scanning'].indexOf(this.link) >= 0 && this.uplink !== 'online',
            connected: this.uplink === 'online',
            error: this.scenario === 'no-uplink' ? 'mgu-uplink unavailable' : this.error,
            link: this.link, uplink: this.uplink,
            signal: net && this.uplink === 'online' ? net.signal : null,
            ip: this.uplink === 'online' ? '172.20.10.5' : null,
            savedList: this.saved.slice(0, 16)
        };
    }
    requireUplink() { if (this.scenario === 'no-uplink') throw new Error('mgu-uplink unavailable'); }
    scan() {
        this.requireUplink();
        return new Promise(resolve => this.later(this.scanMs, () => {
            const list = this.scenario === 'scan-empty' ? [] : NETWORKS.map(n => ({
                ssid: n.ssid, signal: n.signal, secure: n.secure, saved: this.saved.indexOf(n.ssid) >= 0,
                current: n.ssid === this.current && this.uplink === 'online', frequency: 0 }));
            resolve({ supported: true, shared: true, networks: list });
        }));
    }
    join(ssid, password) {
        const net = this.network(ssid);
        this.error = ''; this.link = 'connecting'; this.current = '';
        this.emit('changed');
        this.later(this.connectMs, () => {
            const wrong = net && net.secure && (this.scenario === 'wrong-password' || password === 'wrongpass');
            if (!net) { this.link = 'idle'; this.error = 'network not found'; }
            else if (wrong) { this.link = 'idle'; this.error = 'authentication failed'; }
            else {
                this.link = 'online'; this.current = ssid;
                this.saved = [ssid].concat(this.saved.filter(s => s !== ssid));
            }
            this.emit('changed');
        });
        return Object.assign(this.status(), { joining: true });
    }
    connect(ssid, password) {
        this.requireUplink();
        ssid = String(ssid || '');
        if (!ssid || Buffer.byteLength(ssid) > 32 || /[\x00-\x1f\x7f]/.test(ssid)) throw new Error('Invalid SSID');
        const net = this.network(ssid), known = this.saved.indexOf(ssid) >= 0;
        if (password === null || password === undefined || password === '') {
            if (!known && !(net && !net.secure)) throw new Error('Password required');
        } else if (!/^[\x20-\x7e]{8,63}$/.test(String(password))) throw new Error('Invalid password');
        return this.join(ssid, password);
    }
    reconnect() {
        this.requireUplink();
        const ssid = this.saved[0] || this.current;
        if (!ssid) throw new Error('No saved network');
        return this.join(ssid, null);
    }
    forget(ssid) {
        this.requireUplink();
        if (!this.forgetSupported) throw new Error('forget unsupported by mgu-uplink');
        ssid = String(ssid || '');
        if (this.saved.indexOf(ssid) < 0) throw new Error('Network not saved');
        this.saved = this.saved.filter(s => s !== ssid);
        if (this.current === ssid) { this.current = ''; this.link = 'idle'; }
        this.emit('changed');
        return this.status();
    }
    probe() {
        return this.uplink === 'online' ? { dns: true, https: true, status: 204, fake: true } : { dns: false, https: false, status: 0, error: 'offline', fake: true };
    }
    destroy() { this.timers.forEach(t => clearTimeout(t)); this.timers = []; }
}

/* ------------------------------------------------------------------ */
/* The backend: socket server, ops, frames, status file.               */
/* ------------------------------------------------------------------ */
function envNumber(v, d) { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : d; }

class FakeBackend extends EventEmitter {
    constructor(options) {
        super();
        options = options || {};
        const paths = defaultPaths();
        this.socketPath = options.socketPath || paths.socket;
        this.statusPath = options.statusPath || paths.status;
        const service = String(options.service || 'running').split(':');
        this.service = SERVICE_STATES.indexOf(service[0]) >= 0 ? service[0] : 'running';
        this.serviceDelay = service.length > 1 ? envNumber(service[1], 0) * 1000 : null;
        this.lampaScenario = LAMPA_SCENARIOS.indexOf(options.lampa) >= 0 ? options.lampa : 'ok';
        this.leaseMs = options.leaseMs || 1500;
        this.bootMs = options.bootMs === undefined ? 400 : options.bootMs;
        this.log = options.log || (() => {});
        this.wifi = new FakeWifi(options.wifi || 'ok', { scanMs: envNumber(options.scanMs, 2500), connectMs: envNumber(options.connectMs, 3000) });
        this.lampa = new FakeLampa();
        this.owner = null; this.allowed = false; this.updated = 0; this.generation = 0;
        this.child = false; this.url = ''; this.locale = 'ru-RU'; this.audioRoute = false;
        this.viewport = { width: 1280, height: 480, pixelWidth: 1280, pixelHeight: 480, zoom: 100 };
        this.server = null; this.timers = []; this.popups = []; this.popupNext = 0; this.closedPopups = 0;
        this.frames = FrameDelta.sender({ owner: () => this.owner, allowed: () => this.check(), generation: () => this.generation });
        this.lampa.on('lampa', v => this.event('lampa', v));
        this.lampa.on('media', v => this.event('media', v));
        this.lampa.on('changed', () => this.paint());
        this.lampa.on('navigate', url => {
            // the off-site entry also opens a popup window (like an ad); the app must close it
            if (url === OFFSITE_URL) { this.popups.push({ id: 'fake-popup-' + (++this.popupNext), url: OFFSITE_URL + 'ad', title: 'Ad', loading: false, active: false, popup: true }); this.emitTabs(); }
            this.navigated(url || this.url);
        });
        this.wifi.on('changed', () => this.event('network', this.wifi.probe()));
    }
    now() { const t = process.hrtime(); return t[0] * 1000 + t[1] / 1e6; }
    check() { return this.allowed && this.now() - this.updated < this.leaseMs; }
    writeStatus(state) {
        mkdirp(path.dirname(this.statusPath), 0o700);
        if (state === 'missing') { try { fs.unlinkSync(this.statusPath); } catch (e) { /* none */ } return; }
        const record = { state: state, version: VERSION, at: new Date().toISOString(), pid: process.pid };
        if (state === 'running') record.appUid = 13001;
        if (state === 'backend_exited') record.code = 1;
        fs.writeFileSync(this.statusPath, JSON.stringify(record) + '\n', { mode: 0o644 });
    }
    start() {
        this.writeStatus(this.service);
        if (this.service !== 'running') {
            this.log('service state ' + this.service + ' (no socket)' + (this.serviceDelay !== null ? '; running in ' + this.serviceDelay + ' ms' : ''));
            // like the real supervisor: stay up and refresh the status record every 30 s (the
            // process must not exit, dev/emu.js stops everything when a child exits)
            if (this.serviceDelay === null) { this.keepAlive = setInterval(() => this.writeStatus(this.service), 30000); return Promise.resolve(this); }
            return new Promise(resolve => this.later(this.serviceDelay, () => { this.service = 'running'; resolve(this.start()); }));
        }
        mkdirp(path.dirname(this.socketPath), 0o700);
        try { fs.unlinkSync(this.socketPath); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        return new Promise((resolve, reject) => {
            this.server = net.createServer(socket => this.accept(socket));
            this.server.once('error', reject);
            this.server.listen(this.socketPath, () => {
                fs.chmodSync(this.socketPath, 0o600);
                this.ticker = setInterval(() => this.tick(), 100);
                this.lease = setInterval(() => { if (this.allowed && !this.check()) this.stop('Lampa app does not answer'); }, 100);
                this.log('fake backend listening on ' + this.socketPath);
                resolve(this);
            });
        });
    }
    later(ms, fn) { const t = setTimeout(() => { this.timers.splice(this.timers.indexOf(t), 1); fn(); }, ms); this.timers.push(t); }
    close() {
        clearInterval(this.ticker); clearInterval(this.lease); clearInterval(this.keepAlive);
        this.timers.forEach(t => clearTimeout(t)); this.timers = [];
        this.wifi.destroy();
        if (this.owner) this.owner.socket.destroy();
        const server = this.server; this.server = null;
        return new Promise(resolve => {
            if (!server) return resolve();
            server.close(() => { try { fs.unlinkSync(this.socketPath); } catch (e) { /* gone */ } resolve(); });
        });
    }
    event(name, value) { if (this.owner) this.owner.json({ event: name, value: value }); }
    accept(socket) {
        if (this.owner) { socket.destroy(); return; }
        const channel = this.owner = new Channel(socket);
        this.log('frontend connected');
        channel.json({ event: 'ready' });
        channel.json({ event: 'network', value: this.wifi.probe() });
        channel.on('closed', () => { if (this.owner === channel) { this.owner = null; this.stop('Lampa app disconnected'); this.log('frontend disconnected'); } });
        channel.on('frame', () => socket.destroy());
        channel.on('json', m => this.receive(channel, socket, m));
    }
    receive(channel, socket, m) {
        if (!m || typeof m !== 'object') return socket.destroy();
        if (m.op === 'keyframe') { this.frames.reset(); this.paint(); return; }
        if (m.op === 'state') {
            if (m.frames === 2) channel.frameProtocol = 2;
            if (typeof m.allowed !== 'boolean' || !Number.isInteger(m.generation) || m.generation < 0 || m.generation > 0xffffffff) return socket.destroy();
            const next = m.allowed === true, gen = Number(m.generation) >>> 0, changed = gen !== this.generation;
            this.generation = gen; this.updated = this.now();
            if (this.allowed && !next) this.stop('Lampa app not in foreground');
            this.allowed = next;
            if (changed && next) this.paint();
            return;
        }
        if (!Number.isInteger(m.id)) return socket.destroy();
        Promise.resolve().then(() => this.op(m)).then(result => {
            if (m.password !== undefined) m.password = null;
            channel.json({ id: m.id, result: result || {} });
        }, error => {
            if (m.password !== undefined) m.password = null;
            channel.json({ id: m.id, error: String(error && error.message || error) });
        });
    }
    requireAllowed() { if (!this.check()) throw new Error('Lampa app not in foreground'); }
    requireChild() { this.requireAllowed(); if (!this.child) throw new Error('Lampa is not running'); }
    op(m) {
        switch (m.op) {
            case 'capabilities': return { forget: this.wifi.forgetSupported, version: VERSION + '-fake', engine: 'fake', fake: true, ops: ['touch'] };
            case 'network': return this.wifi.probe();
            case 'start': return this.startPage(m.url, m.options || {});
            case 'navigate': this.requireChild(); this.checkUrl(m.url); this.url = String(m.url); this.lampa.reset(); this.navigated(this.url); this.boot(); return {};
            case 'key': this.requireChild(); this.lampa.key(String(m.key).slice(0, 30)); return {};
            case 'tap': this.requireChild(); this.lampa.tap(Number(m.x) || 0, Number(m.y) || 0); return {};
            case 'scroll': this.requireChild(); this.lampa.scroll(Number(m.delta) || 0); return {};
            case 'touch': {
                // Finger drag: one grid row per 80 px of vertical travel.
                this.requireChild();
                const y = Number(m.y) || 0;
                if (m.phase === 'start') this.touchY = y;
                else if (m.phase === 'move' && this.touchY !== undefined) { const d = this.touchY - y; if (Math.abs(d) >= 80) { this.lampa.scroll(d); this.touchY = y; } }
                else this.touchY = undefined;
                return {};
            }
            case 'hover': case 'drag': case 'text': case 'stopLoading': this.requireChild(); return {};
            case 'back': this.requireChild(); this.lampa.back(false); return {};
            case 'reload': this.requireChild(); this.lampa.reset(); this.boot(); return {};
            case 'resize': return this.resize(m.width, m.height, m.zoom);
            case 'closeTab': {
                this.requireAllowed();
                const i = this.popups.findIndex(t => t.id === m.tabId);
                if (i < 0) throw new Error('Tab nicht vorhanden');
                this.popups.splice(i, 1); this.closedPopups++; this.emitTabs(); return { closing: true };
            }
            case 'mediaAction': this.requireChild(); return this.mediaAction(String(m.action));
            case 'mediaCapabilities': return { pause: true, play: true, seek: true, fake: true };
            case 'audioStatus': return { state: this.audioRoute ? 'routed' : 'idle', route: this.audioRoute, fake: true };
            case 'audioRoute': this.audioRoute = m.enabled === true; return { route: this.audioRoute };
            case 'audioTest': return { played: false, fake: true };
            case 'clearBrowserData': return { cleared: String(m.kind || '') };
            case 'locale': if (typeof m.locale !== 'string' || !/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(m.locale)) throw new Error('Invalid browser locale'); this.locale = m.locale; return {};
            case 'dialogState': return { dialog: null };
            case 'dialogReply': return {};
            case 'wifiStatus': return this.wifi.status();
            case 'wifiScan': return this.wifi.scan();
            case 'wifiConnect': return this.wifi.connect(m.ssid, m.password);
            case 'wifiReconnect': return this.wifi.reconnect();
            case 'wifiForget': return this.wifi.forget(m.ssid);
            case 'stop': this.stop('Lampa closed'); return {};
            default: throw new Error('Unknown Lampa backend command');
        }
    }
    checkUrl(url) {
        const origin = originOf(url);
        if (!origin || ALLOWED_ORIGINS.indexOf(origin) < 0) throw new Error('URL not allowed');
    }
    startPage(url, options) {
        this.requireAllowed();
        this.checkUrl(url);
        const restore = options.restore === true && this.child;
        if (!restore) this.lampa.reset();
        this.lampa.width = this.viewport.width; this.lampa.height = this.viewport.height;
        this.child = true; this.url = String(url);
        this.frames.reset();
        this.event('started');
        this.event('version', 'FakeLampaChrome/0.1 (' + VERSION + ')');
        this.event('viewport', Object.assign({}, this.viewport));
        this.popups = []; this.emitTabs();
        this.navigated(this.url);
        if (!restore) this.boot(); else this.paint();
        return { url: this.url, restored: !!restore };
    }
    emitTabs() { this.event('tabs', [{ id: 'fake-1', url: this.url, title: 'Lampa', loading: false, active: true, popup: false }].concat(this.popups)); }
    navigated(url) {
        this.event('loading', true);
        this.event('navigation', url);
        this.event('navigationState', { url: url, title: url === OFFSITE_URL ? 'Example' : 'Lampa', canBack: url === OFFSITE_URL, canForward: false });
        this.event('loading', false);
        this.paint();
    }
    boot() {
        this.lampa.controllerName = '';
        this.paint();
        this.later(this.bootMs, () => {
            if (!this.child) return;
            if (this.lampaScenario !== 'ok') { this.event('lampa', { type: 'boot-timeout', noNetwork: this.lampaScenario === 'no-network' }); return; }
            this.event('lampa', { type: 'ready' });
            // Lampa toggles 'content' first; the first move enters the card line.
            this.lampa.controllerName = 'content';
            this.event('lampa', { type: 'controller', name: 'content' });
            this.paint();
        });
    }
    resize(width, height, zoom) {
        width = Number(width); height = Number(height); zoom = zoom === undefined ? 100 : Number(zoom);
        if (!Number.isInteger(width) || !Number.isInteger(height) || width < 320 || width > 1280 || height < 200 || height > 720) throw new Error('Invalid viewport');
        if ([100, 125, 150].indexOf(zoom) < 0) throw new Error('Invalid zoom');
        this.viewport = { width: Math.round(width * 100 / zoom), height: Math.round(height * 100 / zoom), pixelWidth: width, pixelHeight: height, zoom: zoom };
        this.frames.reset();
        this.event('viewport', Object.assign({}, this.viewport));
        this.paint();
        return Object.assign({}, this.viewport);
    }
    mediaAction(action) {
        if (this.lampa.screen !== 'player') return { applied: false };
        if (action === 'pause') this.lampa.setPlaying(false);
        else if (action === 'play') this.lampa.setPlaying(true);
        else if (action === 'toggle') this.lampa.setPlaying(!this.lampa.playing);
        else if (action === 'exit') this.lampa.back(false);
        else throw new Error('Unknown media action');
        return { applied: true };
    }
    stop(reason) {
        const wasRunning = this.child;
        this.allowed = false; this.child = false; this.audioRoute = false;
        if (this.lampa.playing) { this.lampa.playing = false; }
        this.frames.reset();
        if (wasRunning) this.event('blocked', reason);
    }
    tick() { if (this.lampa.tick(0.1) || this.dirty) this.paint(); }
    // Draws the synthetic page at the CSS viewport and sends it at pixel size
    // (nearest-neighbour), like a screencast frame of a zoomed page.
    paint() {
        if (!this.child || !this.owner || !this.check()) return;
        // Backpressure: the frame waits for the socket (the next tick retries),
        // so a static page is never left stale on the frontend.
        if (!this.frames.canSend()) { this.dirty = true; return; }
        this.dirty = false;
        const v = this.viewport, page = this.lampa.render(v.width, v.height);
        let rgba = page.rgba;
        if (v.width !== v.pixelWidth || v.height !== v.pixelHeight) {
            rgba = Buffer.alloc(v.pixelWidth * v.pixelHeight * 4);
            for (let y = 0; y < v.pixelHeight; y++) {
                const sy = Math.min(v.height - 1, Math.floor(y * v.height / v.pixelHeight));
                for (let x = 0; x < v.pixelWidth; x++) {
                    const sx = Math.min(v.width - 1, Math.floor(x * v.width / v.pixelWidth));
                    page.rgba.copy(rgba, (y * v.pixelWidth + x) * 4, (sy * v.width + sx) * 4, (sy * v.width + sx) * 4 + 4);
                }
            }
        }
        this.frames.send({ width: v.pixelWidth, height: v.pixelHeight, rgba: rgba });
    }
}

module.exports = { FakeBackend: FakeBackend, FakeLampa: FakeLampa, FakeWifi: FakeWifi, Painter: Painter, defaultPaths: defaultPaths,
    SERVICE_STATES: SERVICE_STATES, WIFI_SCENARIOS: WIFI_SCENARIOS, LAMPA_SCENARIOS: LAMPA_SCENARIOS, NETWORKS: NETWORKS, OFFSITE_URL: OFFSITE_URL };

if (require.main === module) {
    const E = process.env, paths = defaultPaths(E);
    const stamp = () => new Date().toTimeString().slice(0, 8);
    const backend = new FakeBackend({
        socketPath: paths.socket, statusPath: paths.status,
        service: E.FAKE_SERVICE || 'running', wifi: E.FAKE_WIFI || 'ok', lampa: E.FAKE_LAMPA || 'ok',
        scanMs: E.FAKE_SCAN_MS, connectMs: E.FAKE_CONNECT_MS,
        log: line => console.log('[' + stamp() + '] fake: ' + line)
    });
    if (E.FAKE_WIFI && WIFI_SCENARIOS.indexOf(E.FAKE_WIFI) < 0) console.warn('unknown FAKE_WIFI ' + E.FAKE_WIFI + '; using ok (' + WIFI_SCENARIOS.join('|') + ')');
    console.log('fake backend: socket ' + paths.socket + ', status ' + paths.status + ', service ' + (E.FAKE_SERVICE || 'running') +
        ', wifi ' + backend.wifi.scenario + ', lampa ' + backend.lampaScenario);
    backend.start().catch(e => { console.error(e.stack || e); process.exit(1); });
    let closing = false;
    const shutdown = () => {
        if (closing) return; closing = true;
        backend.close().then(() => { try { fs.unlinkSync(paths.status); } catch (e) { /* none */ } process.exit(0); });
    };
    process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
}
