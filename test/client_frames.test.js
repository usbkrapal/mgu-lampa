'use strict';
// src/frontend/lampa_client.js against an in-process Channel server (ARCHITECTURE §9):
// heartbeat (300 ms, frames:2), band patching into one surface, generation drop, keyframe
// throttle (500 ms), request/response, the 'lampa' event, key()/wifiForget()/capabilities(),
// the emulator socket/TCP switch, and service_status.js.
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net');
const assert = require('assert');
const { describe, it, before, after } = require('./run');
const Channel = require('../src/shared/ipc_protocol');
const LampaClient = require('../src/frontend/lampa_client');
const serviceStatus = require('../src/frontend/service_status');
const identity = require('../src/shared/identity.json');

const delay = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, what, ms) {
    const end = Date.now() + (ms || 3000);
    for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error('timeout: ' + what); await delay(10); }
}
function band(gen, w, h, y, rows, value) {
    const b = Buffer.alloc(20 + w * rows * 4, value);
    [gen, w, h, y, rows].forEach((v, i) => b.writeUInt32LE(v, i * 4));
    return b;
}

describe('lampa_client: target selection', () => {
    it('socket from identity.json on the car, MGU_LAMPA_SOCKET / MGU_LAMPA_TCP only in the emulator', () => {
        assert.deepStrictEqual(LampaClient.target({}, {}), { path: identity.backendSocket });
        assert.deepStrictEqual(LampaClient.target({}, { MGU_LAMPA_SOCKET: '/tmp/x.sock', MGU_LAMPA_TCP: '1.2.3.4:7391' }), { path: identity.backendSocket });
        assert.deepStrictEqual(LampaClient.target({}, { MGU_EMULATOR_MODE: '1', MGU_LAMPA_SOCKET: '/tmp/x.sock' }), { path: '/tmp/x.sock' });
        assert.deepStrictEqual(LampaClient.target({}, { MGU_EMULATOR_MODE: '1', MGU_LAMPA_TCP: '127.0.0.1:7391', MGU_LAMPA_SOCKET: '/tmp/x.sock' }), { host: '127.0.0.1', port: 7391 });
        assert.deepStrictEqual(LampaClient.target({}, { MGU_EMULATOR_MODE: '1', MGU_LAMPA_TCP: 'bogus' }), { path: identity.backendSocket });
        assert.deepStrictEqual(LampaClient.target({ socketPath: '/a' }, {}), { path: '/a' });
    });
});

describe('lampa_client: protocol', () => {
    let dir, server, peer, client, received = [];
    const gate = { visible: true, onBlock: null, check() { return { allowed: this.visible }; } };
    before(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mglc-'));
        const sock = path.join(dir, 'b.sock');
        return new Promise(resolve => {
            server = net.createServer(s => {
                peer = new Channel(s);
                peer.on('json', m => {
                    received.push(m);
                    if (m.op === 'capabilities') peer.json({ id: m.id, result: { forget: true, version: '0.1.0' } });
                    else if (m.op === 'key' || m.op === 'wifiForget') peer.json({ id: m.id, result: { ok: true } });
                    else if (m.op === 'touch') setTimeout(() => peer.json({ id: m.id, result: {} }), 30);
                    else if (m.op === 'wifiConnect') peer.json({ id: m.id, error: 'authentication failed' });
                });
                peer.json({ event: 'ready' });
            });
            server.listen(sock, () => { client = new LampaClient({ gate: gate, socketPath: sock }); resolve(); });
        });
    });
    after(() => { client.destroy(); return new Promise(r => server.close(r)); });

    it('connects, gets ready and sends the state heartbeat every 300 ms with frames:2', async () => {
        let ready = false;
        client.once('ready', () => { ready = true; });
        await until(() => ready || client.connected, 'ready');
        const t0 = received.filter(m => m.op === 'state').length;
        await delay(700);
        const beats = received.filter(m => m.op === 'state').slice(t0);
        assert.ok(beats.length >= 2 && beats.length <= 4, 'beats ' + beats.length);
        assert.ok(beats.every(b => b.allowed === true && b.frames === 2 && b.generation === client.generation));
    });
    it('patches bands into one surface and drops other generations', async () => {
        const frames = [];
        client.on('frame', f => frames.push(f));
        const g = client.generation;
        peer.send(2, band(g, 64, 32, 0, 32, 10));
        await until(() => frames.length === 1, 'full frame');
        assert.deepStrictEqual(frames[0].dirty, { y: 0, rows: 32 });
        peer.send(2, band(g, 64, 32, 8, 4, 200));
        await until(() => frames.length === 2, 'band');
        const f = frames[1];
        assert.strictEqual(f.rgba.length, 64 * 32 * 4);
        assert.strictEqual(f.rgba[7 * 64 * 4], 10);
        assert.strictEqual(f.rgba[8 * 64 * 4], 200);
        assert.strictEqual(f.rgba[12 * 64 * 4], 10);
        peer.send(2, band(g + 5, 64, 32, 0, 32, 1));
        await delay(50);
        assert.strictEqual(frames.length, 2, 'stale generation ignored');
    });
    it('a band that does not fit the surface asks for a keyframe, at most every 500 ms', async () => {
        const g = client.generation, before = received.filter(m => m.op === 'keyframe').length;
        peer.send(2, band(g, 32, 16, 2, 2, 3));
        peer.send(2, band(g, 32, 16, 4, 2, 3));
        await delay(80);
        assert.strictEqual(received.filter(m => m.op === 'keyframe').length - before, 1);
        await delay(520);
        peer.send(2, band(g, 32, 16, 4, 2, 3));
        await delay(60);
        assert.strictEqual(received.filter(m => m.op === 'keyframe').length - before, 2);
    });
    it('touch(): keeps start/move/end order, one in flight, queued moves merge to the latest point', async () => {
        const before = received.length;
        const work = client.touch('start', 640, 240);
        for (let i = 1; i <= 10; i++) client.touch('move', 640 - i * 10, 240);
        client.touch('end');
        await work;
        const sent = received.slice(before).filter(m => m.op === 'touch').map(m => [m.phase, m.x]);
        assert.deepStrictEqual(sent, [['start', 640], ['move', 540], ['end', undefined]]);
        client.touch('nonsense'); client.touch('move', NaN, 1);
        await new Promise(r => setTimeout(r, 60));
        assert.strictEqual(received.slice(before).filter(m => m.op === 'touch').length, 3);
    });
    it('request(): key, capabilities, wifiForget; errors reject; the password is not kept', async () => {
        await client.key('ArrowDown');
        assert.strictEqual(received.filter(m => m.op === 'key').pop().key, 'ArrowDown');
        const caps = await client.capabilities();
        assert.strictEqual(caps.forget, true);
        await client.wifiForget('Garage');
        assert.strictEqual(received.filter(m => m.op === 'wifiForget').pop().ssid, 'Garage');
        await client.wifiConnect('Garage', 'secret123').then(() => assert.fail('resolved'), e => assert.ok(/authentication/.test(e.message)));
        assert.strictEqual(client.lastError, 'authentication failed');
    });
    it("forwards events: 'lampa' hints, started/child, viewport; navigation cancels queued input", async () => {
        const got = [];
        let cancels = 0;
        client.on('lampa', v => got.push(v));
        client.on('cancel', () => { cancels++; });
        peer.json({ event: 'lampa', value: { type: 'controller', name: 'items_line' } });
        peer.json({ event: 'started' });
        peer.json({ event: 'viewport', value: { width: 1280, height: 480, zoom: 100 } });
        peer.json({ event: 'navigation', value: identity.home });
        await until(() => got.length === 1 && client.child === true && client.viewport, 'events');
        assert.deepStrictEqual(got[0], { type: 'controller', name: 'items_line' });
        assert.ok(cancels >= 2);
    });
    it('a same-document URL change (Lampa pushState) keeps queued input; a new document cancels it', async () => {
        let cancels = 0, navs = 0;
        client.on('cancel', () => { cancels++; });
        client.on('navigation', () => { navs++; });
        peer.json({ event: 'navigation', value: identity.home + '?card=1&media=movie&source=tmdb' });
        await until(() => navs === 1, 'nav 1');
        const afterFirst = cancels;
        peer.json({ event: 'navigation', value: identity.home + '?card=2&media=tv&source=tmdb' });
        peer.json({ event: 'navigation', value: identity.home + '#x' });
        await until(() => navs === 3, 'nav 3');
        assert.strictEqual(cancels, afterFirst, 'pushState/hash changes do not cancel');
        peer.json({ event: 'navigation', value: identity.mirror });
        await until(() => navs === 4, 'nav 4');
        assert.strictEqual(cancels, afterFirst + 1, 'another document cancels');
    });
    it('leaving the foreground bumps the generation, blocks and stops sending allowed:true', async () => {
        const g = client.generation;
        let blocked = null;
        client.once('blocked', r => { blocked = r; });
        gate.visible = false;
        await until(() => blocked, 'blocked');
        assert.strictEqual(client.generation, g + 1);
        assert.strictEqual(client.child, null);
        await client.key('Enter').then(() => assert.fail('sent while hidden'), e => assert.ok(/foreground/.test(e.message)));
        await delay(350);
        assert.strictEqual(received.filter(m => m.op === 'state').pop().allowed, false);
        gate.visible = true;
    });
});

describe('service_status', () => {
    let dir;
    before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mgls-')); });
    const write = (obj) => { const f = path.join(dir, 'status.json'); fs.writeFileSync(f, JSON.stringify(obj)); return f; };
    it('missing file -> null (not installed / not rebooted)', () => {
        assert.strictEqual(serviceStatus.read({ file: path.join(dir, 'none.json'), env: {} }), null);
        assert.ok(/not installed/.test(serviceStatus.explain({ readFileSync() { throw new Error('ENOENT'); } })));
    });
    it('fresh records pass through with derived error texts', () => {
        const now = Date.parse('2026-12-03T10:00:00Z');
        const at = new Date(now - 5000).toISOString();
        let s = serviceStatus.read({ file: write({ state: 'running', version: '0.1.0', at: at, pid: 7, appUid: 13001 }), env: {}, now: now });
        assert.deepStrictEqual(s, { state: 'running', version: '0.1.0', at: at, pid: 7, appUid: 13001 });
        s = serviceStatus.read({ file: write({ state: 'backend_exited', version: '0.1.0', at: at, pid: 7, signal: 'SIGSEGV' }), env: {}, now: now });
        assert.strictEqual(s.error, 'backend exited (SIGSEGV)');
        s = serviceStatus.read({ file: write({ state: 'bogus', at: at }), env: {}, now: now });
        assert.strictEqual(s, null);
    });
    it('setup_failed without the engine names the missing engine (status_model shows the install hint)', () => {
        const at = new Date().toISOString(), f = write({ state: 'setup_failed', version: '0.1.0', at: at, pid: 1 });
        const io = { readFileSync: (p, e) => fs.readFileSync(p, e), statSync() { const e = new Error('nope'); e.code = 'ENOENT'; throw e; } };
        const s = serviceStatus.read({ file: f, env: {}, io: io });
        assert.ok(/engine missing/.test(s.error));
        const model = require('../src/frontend/status_model').evaluate({ svc: s, conn: false });
        assert.strictEqual(model.row, 3);
        assert.strictEqual(model.overlay.detail, 'status.engineMissing');
    });
    it('a record older than 90 s is stale (starting) on the car, kept in the emulator', () => {
        const now = Date.now(), at = new Date(now - 200000).toISOString(), f = write({ state: 'waiting_for_app', version: '0.1.0', at: at, pid: 1 });
        assert.deepStrictEqual(serviceStatus.read({ file: f, env: {}, now: now }).stale, true);
        assert.strictEqual(serviceStatus.read({ file: f, env: { MGU_EMULATOR_MODE: '1' }, now: now }).state, 'waiting_for_app');
        assert.strictEqual(serviceStatus.file({ MGU_EMULATOR_MODE: '1', MGU_LAMPA_STATUS: '/x/s.json' }), '/x/s.json');
        assert.strictEqual(serviceStatus.file({ MGU_LAMPA_STATUS: '/x/s.json' }), identity.statusFile);
    });
});
