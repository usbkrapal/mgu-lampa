'use strict';
// dev/fake_backend.js end to end at the protocol level (ARCHITECTURE §8, §9):
// a minimal client speaks the real Channel framing (src/shared/ipc_protocol.js),
// sends the 300 ms state heartbeat, and drives start -> frames -> keys ->
// root-back -> player/media -> Wi-Fi scenarios -> service states.
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), cp = require('child_process');
const assert = require('assert');
const { describe, it, before, after } = require('./run');
const Channel = require('../src/shared/ipc_protocol');
const fake = require('../dev/fake_backend');
const identity = require('../src/shared/identity.json');

const ROOT = path.resolve(__dirname, '..');
function rmrf(target) {
    let st;
    try { st = fs.lstatSync(target); } catch (e) { return; }
    if (st.isDirectory()) { fs.readdirSync(target).forEach(n => rmrf(path.join(target, n))); fs.rmdirSync(target); }
    else fs.unlinkSync(target);
}
const delay = ms => new Promise(r => setTimeout(r, ms));
// Short paths: Unix socket names are limited to ~104 bytes.
function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'mgl-')); }

class Client {
    constructor(socketPath) { this.socketPath = socketPath; this.events = []; this.frames = []; this.pending = {}; this.next = 0; this.generation = 1; this.allowed = true; this.waiters = []; }
    connect() {
        return new Promise((resolve, reject) => {
            const s = this.socket = net.createConnection(this.socketPath);
            s.once('error', reject);
            s.once('connect', () => {
                this.channel = new Channel(s);
                this.channel.on('json', m => this.receive(m));
                this.channel.on('frame', b => this.frame(b));
                this.closed = new Promise(r => this.channel.on('closed', r));
                this.beat();
                this.timer = setInterval(() => this.beat(), 300);
                resolve(this);
            });
        });
    }
    beat() { if (this.channel && this.heartbeat !== false) this.channel.json({ op: 'state', allowed: this.allowed, generation: this.generation, frames: 2 }); }
    receive(m) {
        if (m.id) { const p = this.pending[m.id]; delete this.pending[m.id]; if (p) { if (m.error) p.reject(new Error(m.error)); else p.resolve(m.result); } this.raw = (this.raw || []).concat([m]); }
        else this.events.push(m);
        this.check();
    }
    frame(b) {
        const f = { generation: b.readUInt32LE(0), width: b.readUInt32LE(4), height: b.readUInt32LE(8), y: b.readUInt32LE(12), rows: b.readUInt32LE(16), length: b.length };
        assert.strictEqual(b.length, 20 + f.width * f.rows * 4, 'band size');
        this.frames.push(f);
        this.check();
    }
    request(op, args) {
        const id = ++this.next;
        return new Promise((resolve, reject) => {
            this.pending[id] = { resolve: resolve, reject: reject };
            this.channel.json(Object.assign({}, args || {}, { id: id, op: op }));
        });
    }
    // Resolves with the first item (event or frame) after `from` matching pred.
    waitFor(kind, pred, from, ms) {
        const list = kind === 'frame' ? this.frames : this.events;
        from = from || 0;
        return new Promise((resolve, reject) => {
            const w = { test: () => { for (let i = from; i < list.length; i++) if (pred(list[i])) return list[i]; return null; } };
            w.done = resolve;
            w.timer = setTimeout(() => { this.waiters.splice(this.waiters.indexOf(w), 1); reject(new Error('timeout waiting for ' + kind + ' ' + pred)); }, ms || 3000);
            this.waiters.push(w);
            this.check();
        });
    }
    lampa(type, from, ms) { return this.waitFor('event', e => e.event === 'lampa' && e.value && e.value.type === type, from, ms); }
    event(name, from, ms) { return this.waitFor('event', e => e.event === name, from, ms); }
    check() {
        this.waiters.slice().forEach(w => { const hit = w.test(); if (hit) { clearTimeout(w.timer); this.waiters.splice(this.waiters.indexOf(w), 1); w.done(hit); } });
    }
    close() { clearInterval(this.timer); if (this.socket) this.socket.destroy(); }
}

function backend(dir, options) {
    return new fake.FakeBackend(Object.assign({ socketPath: path.join(dir, 'b.sock'), statusPath: path.join(dir, 'status.json'),
        scanMs: 50, connectMs: 80, bootMs: 50 }, options || {}));
}

describe('fake backend: Lampa session over the Channel protocol', () => {
    let dir, server, client;
    before(() => {
        dir = tmpDir();
        server = backend(dir);
        return server.start().then(() => new Client(server.socketPath).connect()).then(c => { client = c; });
    });
    after(() => { if (client) client.close(); return server.close().then(() => rmrf(dir)); });

    it('greets with ready + network, writes a running status file', () => {
        return client.event('ready').then(() => client.event('network')).then(e => {
            assert.strictEqual(e.value.https, true);
            const st = JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8'));
            assert.strictEqual(st.state, 'running');
            assert.ok(/^\d+\.\d+\.\d+$/.test(st.version));
            assert.strictEqual((fs.statSync(server.socketPath).mode & 0o777), 0o600);
        });
    });
    it('a second frontend connection is refused while one owns the backend', () => {
        return new Promise(resolve => {
            const s = net.createConnection(server.socketPath);
            s.on('error', () => {});
            s.on('close', resolve);
        });
    });
    it('capabilities and resize', () => {
        return client.request('capabilities').then(r => {
            assert.strictEqual(r.forget, true);
            assert.ok(r.version);
            return client.request('resize', { width: 1280, height: 480, zoom: 100 });
        }).then(v => assert.deepStrictEqual(v, { width: 1280, height: 480, pixelWidth: 1280, pixelHeight: 480, zoom: 100 }));
    });
    it('rejects start URLs outside lampa.mx and the mirror', () => {
        return client.request('start', { url: 'https://evil.example/' }).then(() => assert.fail('accepted'), e => assert.ok(/not allowed/.test(e.message)));
    });
    it('start(home) -> started, navigation, full 1280x480 frame, lampa ready + controller', () => {
        const at = client.events.length;
        return client.request('start', { url: identity.home, options: { restore: true } }).then(r => {
            assert.strictEqual(r.url, identity.home);
            return client.event('started', at);
        }).then(() => client.waitFor('event', e => e.event === 'navigation' && e.value === identity.home, at))
            .then(() => client.waitFor('frame', f => f.y === 0 && f.rows === 480))
            .then(f => { assert.strictEqual(f.width, 1280); assert.strictEqual(f.height, 480); assert.strictEqual(f.generation, client.generation); })
            .then(() => client.lampa('ready', at))
            .then(() => client.lampa('controller', at));
    });
    it('a key moves the focus: only a changed row band is sent', () => {
        const at = client.frames.length, ev = client.events.length;
        return client.request('key', { key: 'ArrowRight' })
            .then(() => client.waitFor('frame', f => f.rows < f.height, at))
            .then(f => assert.ok(f.y > 0 || f.rows < 480))
            .then(() => client.waitFor('event', e => e.event === 'lampa' && e.value.type === 'controller' && e.value.name === 'items_line', ev));
    });
    it('Escape at the Lampa root emits root-back and stays on the page', () => {
        const at = client.events.length;
        return client.request('key', { key: 'Escape' }).then(() => client.lampa('root-back', at));
    });
    it('card -> full_start -> player: media playing, pause, back destroys the player', () => {
        const at = client.events.length;
        const ctl = (name, from) => client.waitFor('event', e => e.event === 'lampa' && e.value.type === 'controller' && e.value.name === name, from);
        return client.request('key', { key: 'Enter' })
            .then(() => ctl('full_start', at))
            .then(() => client.request('key', { key: 'Enter' }))
            .then(() => ctl('player', at))
            .then(() => client.lampa('player', at))
            .then(e => assert.strictEqual(e.value.state, 'start'))
            .then(() => client.waitFor('event', e => e.event === 'media' && e.value.playing === true && e.value.audible === true, at))
            .then(() => { const f = client.frames.length; return client.waitFor('frame', x => x.rows > 0, f, 2000); })   // the picture moves while playing
            .then(() => { const m = client.events.length; return client.request('mediaAction', { action: 'pause' }).then(r => { assert.strictEqual(r.applied, true); return client.waitFor('event', e => e.event === 'media' && e.value.playing === false && e.value.paused === true, m); }); })
            .then(() => { const m = client.events.length; return client.request('key', { key: 'Escape' }).then(() => client.waitFor('event', e => e.event === 'lampa' && e.value.type === 'player' && e.value.state === 'destroy', m)); })
            .then(() => { const m = client.events.length; return client.request('key', { key: 'Backspace' }).then(() => ctl('items_line', m)); })
            .then(() => { const m = client.events.length; return client.request('key', { key: 'Escape' }).then(() => client.lampa('root-back', m)); });
    });
    it('tap on a card opens it; scroll is accepted', () => {
        const at = client.events.length;
        return client.request('tap', { x: 320, y: 100 })
            .then(() => client.waitFor('event', e => e.event === 'lampa' && e.value.type === 'controller' && e.value.name === 'full_start', at))
            .then(() => client.request('key', { key: 'Escape' }))
            .then(() => client.request('scroll', { delta: 120, options: { x: 600, y: 200 } }));
    });
    it('keyframe request resends a full frame', () => {
        const at = client.frames.length;
        client.channel.json({ op: 'keyframe' });
        return client.waitFor('frame', f => f.y === 0 && f.rows === f.height, at);
    });
    it('zoom 125: CSS viewport shrinks, pixels stay 1280x480', () => {
        const at = client.frames.length;
        return client.request('resize', { width: 1280, height: 480, zoom: 125 }).then(v => {
            assert.deepStrictEqual([v.width, v.height, v.pixelWidth, v.pixelHeight], [1024, 384, 1280, 480]);
            return client.waitFor('frame', f => f.width === 1280 && f.rows === 480, at);
        }).then(() => client.request('resize', { width: 1280, height: 480, zoom: 100 }));
    });
    it('Wi-Fi ok: status, scan (incl. 32-byte and Cyrillic SSIDs), connect, forget; password never echoed', () => {
        let status;
        return client.request('wifiStatus').then(s => {
            assert.strictEqual(s.connected, true); assert.strictEqual(s.uplink, 'online'); assert.strictEqual(s.ssid, 'Garage');
            assert.strictEqual(s.supported, true); assert.ok(Array.isArray(s.savedList)); assert.ok(s.ip);
            return client.request('wifiScan');
        }).then(r => {
            assert.ok(r.networks.length >= 5);
            assert.ok(r.networks.some(n => Buffer.byteLength(n.ssid) === 32));
            assert.ok(r.networks.some(n => /[а-я]/i.test(n.ssid)));
            assert.ok(r.networks.some(n => n.secure === false));
            r.networks.forEach(n => assert.deepStrictEqual(Object.keys(n).sort(), ['current', 'frequency', 'saved', 'secure', 'signal', 'ssid']));
            return client.request('wifiConnect', { ssid: 'Дача 5G', password: 'secret-pass-123' });
        }).then(s => {
            assert.strictEqual(s.joining, true);
            return delay(200).then(() => client.request('wifiStatus'));
        }).then(s => {
            status = s;
            assert.strictEqual(s.connected, true); assert.strictEqual(s.ssid, 'Дача 5G'); assert.strictEqual(s.savedList[0], 'Дача 5G');
            assert.ok(JSON.stringify(client.raw).indexOf('secret-pass-123') < 0, 'password echoed');
            return client.request('wifiConnect', { ssid: 'Garage', password: 'short' }).then(() => assert.fail('short PSK accepted'), e => assert.ok(/password/i.test(e.message)));
        }).then(() => client.request('wifiForget', { ssid: status.ssid })).then(s => {
            assert.ok(s.savedList.indexOf('Дача 5G') < 0);
            assert.strictEqual(s.connected, false);
            return client.request('wifiReconnect');
        }).then(s => assert.strictEqual(s.joining, true)).then(() => delay(200)).then(() => client.request('network')).then(p => assert.strictEqual(p.https, true));
    });
    it('unknown ops are errors, not crashes', () => {
        return client.request('vaultUnlock', { password: 'x' }).then(() => assert.fail('accepted'), e => assert.ok(/Unknown/.test(e.message)));
    });
    it('the foreground lease: allowed=false blocks and stops frames', () => {
        const at = client.events.length;
        client.allowed = false; client.generation++; client.beat();
        return client.event('blocked', at).then(() => {
            const n = client.frames.length;
            return delay(400).then(() => {
                assert.strictEqual(client.frames.length, n);
                return client.request('key', { key: 'Enter' }).then(() => assert.fail('accepted'), e => assert.ok(/foreground|not running/.test(e.message)));
            });
        }).then(() => { client.allowed = true; client.generation++; client.beat(); });
    });
});

describe('fake backend: heartbeat timeout', () => {
    it('stops Lampa when the frontend stops sending state', () => {
        const dir = tmpDir(), server = backend(dir, { leaseMs: 300 });
        let client;
        return server.start().then(() => new Client(server.socketPath).connect()).then(c => {
            client = c;
            return client.request('start', { url: identity.mirror });
        }).then(() => {
            const at = client.events.length;
            client.heartbeat = false;
            return client.event('blocked', at, 2000);
        }).then(e => assert.ok(/answer/.test(e.value)), e => { throw e; })
            .then(() => { client.close(); return server.close(); }, e => { client.close(); return server.close().then(() => { throw e; }); })
            .then(() => rmrf(dir));
    });
});

describe('fake backend: scripted scenarios', () => {
    function session(options, fn) {
        const dir = tmpDir(), server = backend(dir, options);
        let client = null;
        const done = () => { if (client) client.close(); return server.close().then(() => rmrf(dir)); };
        return server.start().then(() => new Client(server.socketPath).connect()).then(c => { client = c; return fn(client, server, dir); })
            .then(done, e => done().then(() => { throw e; }));
    }
    it('FAKE_WIFI=wrong-password: connect ends with an error, not connected', () => session({ wifi: 'wrong-password' }, c =>
        c.request('wifiConnect', { ssid: 'iPhone (Анна)', password: 'correct horse' }).then(s => {
            assert.strictEqual(s.joining, true);
            return delay(200).then(() => c.request('wifiStatus'));
        }).then(s => {
            assert.strictEqual(s.connected, false);
            assert.ok(/authentication/.test(s.error));
            assert.strictEqual(s.joining, false);
        })));
    it('FAKE_WIFI=no-uplink: status says down, scan/connect fail', () => session({ wifi: 'no-uplink' }, c =>
        c.request('wifiStatus').then(s => {
            assert.strictEqual(s.uplink, 'down'); assert.strictEqual(s.connected, false); assert.ok(s.error);
            return c.request('wifiScan');
        }).then(() => assert.fail('scan accepted'), e => assert.ok(/uplink/.test(e.message)))
            .then(() => c.request('network')).then(p => assert.strictEqual(p.https, false))));
    it('FAKE_WIFI=scan-empty: no networks', () => session({ wifi: 'scan-empty' }, c =>
        c.request('wifiScan').then(r => assert.deepStrictEqual(r.networks, []))));
    it('FAKE_WIFI=no-forget: capability off and forget fails', () => session({ wifi: 'no-forget' }, c =>
        c.request('capabilities').then(r => {
            assert.strictEqual(r.forget, false);
            return c.request('wifiForget', { ssid: 'Garage' });
        }).then(() => assert.fail('forget accepted'), e => assert.ok(/unsupported/.test(e.message)))));
    it('FAKE_WIFI=offline: searching, saved network, open network joins without a password', () => session({ wifi: 'offline' }, c =>
        c.request('wifiStatus').then(s => {
            assert.strictEqual(s.connected, false); assert.strictEqual(s.uplink, 'searching'); assert.strictEqual(s.saved, true); assert.strictEqual(s.joining, false);
            return c.request('wifiConnect', { ssid: 'Free_Airport_WiFi', password: null });
        }).then(() => delay(200)).then(() => c.request('wifiStatus')).then(s => {
            assert.strictEqual(s.connected, true); assert.strictEqual(s.ssid, 'Free_Airport_WiFi');
        })));
    it('FAKE_LAMPA=boot-timeout / no-network: lampa boot-timeout instead of ready', () => session({ lampa: 'no-network' }, c => {
        const at = c.events.length;
        return c.request('start', { url: identity.home }).then(() => c.lampa('boot-timeout', at)).then(e => {
            assert.strictEqual(e.value.noNetwork, true);
            assert.ok(!c.events.slice(at).some(x => x.event === 'lampa' && x.value.type === 'ready'));
        });
    }));
    it('menu EXTERNAL navigates off-site; Escape returns to Lampa', () => session({}, c => {
        const at = c.events.length;
        return c.request('start', { url: identity.home })
            .then(() => c.lampa('ready', at))
            .then(() => c.request('key', { key: 'ArrowLeft' }))
            .then(() => c.request('tap', { x: 60, y: 60 + 4 * 56 + 20 }))
            .then(() => c.waitFor('event', e => e.event === 'navigation' && e.value === fake.OFFSITE_URL, at))
            .then(() => { const n = c.events.length; return c.request('key', { key: 'Escape' }).then(() => c.waitFor('event', e => e.event === 'navigation' && e.value === identity.home, n)); });
    }));
});

describe('fake backend: service states (FAKE_SERVICE)', () => {
    it('waiting_for_app writes the status file and opens no socket', () => {
        const dir = tmpDir(), server = backend(dir, { service: 'waiting_for_app' });
        return server.start().then(() => {
            assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8')).state, 'waiting_for_app');
            assert.ok(!fs.existsSync(server.socketPath));
        }).then(() => server.close()).then(() => rmrf(dir));
    });
    it('missing removes the status file', () => {
        const dir = tmpDir(), server = backend(dir, { service: 'missing' });
        fs.writeFileSync(path.join(dir, 'status.json'), '{}');
        return server.start().then(() => assert.ok(!fs.existsSync(path.join(dir, 'status.json')))).then(() => server.close()).then(() => rmrf(dir));
    });
    it('starting:0.2 becomes running and listens', () => {
        const dir = tmpDir(), server = backend(dir, { service: 'starting:0.2' });
        assert.strictEqual(fs.existsSync(server.socketPath), false);
        return server.start().then(() => {
            assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8')).state, 'running');
            return new Client(server.socketPath).connect();
        }).then(c => c.event('ready').then(() => c.close())).then(() => server.close()).then(() => rmrf(dir));
    });
});

describe('dev/fake_backend.js as a program', () => {
    it('listens on MGU_LAMPA_SOCKET with the FAKE_* environment and exits on SIGTERM', function () {
        this.timeout(8000);
        const dir = tmpDir(), sock = path.join(dir, 'p.sock');
        const env = Object.assign({}, process.env, { MGU_LAMPA_SOCKET: sock, MGU_LAMPA_STATUS: path.join(dir, 's.json'), FAKE_WIFI: 'no-forget' });
        const child = cp.spawn(process.execPath, [path.join(ROOT, 'dev', 'fake_backend.js')], { env: env, stdio: ['ignore', 'pipe', 'pipe'] });
        const exited = new Promise(r => child.on('exit', r));
        const waitSocket = (n) => fs.existsSync(sock) ? Promise.resolve() : n > 0 ? delay(50).then(() => waitSocket(n - 1)) : Promise.reject(new Error('no socket'));
        let client;
        return waitSocket(80).then(() => new Client(sock).connect()).then(c => { client = c; return c.request('capabilities'); })
            .then(r => assert.strictEqual(r.forget, false))
            .then(() => { client.close(); child.kill('SIGTERM'); return exited; })
            .then(() => { assert.ok(!fs.existsSync(sock)); rmrf(dir); }, e => { child.kill('SIGKILL'); throw e; });
    });
    it('defaultPaths keeps the socket path short enough for Unix sockets', () => {
        const p = fake.defaultPaths({});
        assert.ok(Buffer.byteLength(p.socket) < 104, p.socket);
        assert.strictEqual(path.dirname(p.status), path.dirname(p.socket));
        assert.deepStrictEqual(fake.defaultPaths({ MGU_LAMPA_SOCKET: '/tmp/x.sock', MGU_LAMPA_STATUS: '/tmp/s.json' }), { socket: '/tmp/x.sock', status: '/tmp/s.json' });
    });
});
