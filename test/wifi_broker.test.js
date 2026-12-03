'use strict';
// network/control.js serve() with an injected peerUid stub and a fake adapter.
const assert = require('assert'), fs = require('fs'), path = require('path'), net = require('net');
const { describe, it, before, after } = require('./run');
const { mkdtemp, rmrf } = require('./lib/runtime_tmp');
const serve = require('../network/control');

const SECRET = 'fixture-secret-password';

function fakeAdapter() {
    const calls = [];
    return {
        calls,
        status: () => { calls.push(['status']); return { supported: true, ssid: 'Home' }; },
        capabilities: () => { calls.push(['capabilities']); return { forget: true, openNetworks: true, uplinkVersion: '0.7.20' }; },
        scan: () => { calls.push(['scan']); return new Promise(r => setTimeout(() => r({ networks: [{ ssid: 'Home', signal: -50, secure: true }] }), 20)); },
        connect: (ssid, password) => { calls.push(['connect', ssid, password]); if (ssid === 'fail') return Promise.reject(new Error('join failed for ' + password)); return Promise.resolve({ joining: true }); },
        reconnect: () => { calls.push(['reconnect']); return { joining: true }; },
        forget: ssid => { calls.push(['forget', ssid]); return { saved: false }; }
    };
}
function send(socket, data, options) {
    options = options || {};
    return new Promise((resolve, reject) => {
        const s = net.createConnection(socket); let out = '';
        s.on('connect', () => { if (Array.isArray(data)) data.forEach(d => s.write(d)); else s.write(data); });
        s.on('data', b => { out += b; });
        s.on('error', e => { if (['EPIPE', 'ECONNRESET'].indexOf(e.code) >= 0) resolve(out); else reject(e); });
        s.on('close', () => resolve(out));
        if (options.keep) setTimeout(() => s.end(), options.keep);
    });
}

describe('wifi broker (network/control.js)', () => {
    let dir, socket, server, adapter, peer = 3917;
    before(done => {
        dir = mkdtemp('lb-'); socket = path.join(dir, 'c.sock'); adapter = fakeAdapter();
        server = serve({ adapter, socket, uid: 3917, group: process.getgid(), peerUid: () => peer });
        server.on('listening', () => setTimeout(done, 10));
    });
    after(done => { server.close(() => { rmrf(dir); done(); }); });

    it('creates the socket 0660 (never wider)', () => {
        const st = fs.statSync(socket);
        assert.ok(st.isSocket());
        assert.strictEqual(st.mode & 0o777, 0o660);
        assert.strictEqual(st.gid, process.getgid());
    });
    it('destroys a connection from any other UID without an answer', async () => {
        peer = 12345;
        try {
            const n = adapter.calls.length;
            assert.strictEqual(await send(socket, '{"op":"status"}\n'), '');
            assert.strictEqual(adapter.calls.length, n);
        } finally { peer = 3917; }
    });
    it('destroys the connection when peerUid throws', async () => {
        const saved = peer; peer = undefined;
        try { assert.strictEqual(await send(socket, '{"op":"status"}\n'), ''); } finally { peer = saved; }
    });
    it('answers status and capabilities', async () => {
        assert.deepStrictEqual(JSON.parse(await send(socket, '{"op":"status"}\n')), { result: { supported: true, ssid: 'Home' } });
        assert.deepStrictEqual(JSON.parse(await send(socket, '{"op":"capabilities"}\n')).result, { forget: true, openNetworks: true, uplinkVersion: '0.7.20' });
    });
    it('awaits asynchronous scans', async () => {
        assert.strictEqual(JSON.parse(await send(socket, '{"op":"scan"}\n')).result.networks[0].ssid, 'Home');
    });
    it('connect passes the password to the adapter but never back to the caller', async () => {
        const reply = await send(socket, JSON.stringify({ op: 'connect', ssid: 'Home', password: SECRET }) + '\n');
        assert.deepStrictEqual(JSON.parse(reply), { result: { joining: true } });
        assert.deepStrictEqual(adapter.calls[adapter.calls.length - 1], ['connect', 'Home', SECRET]);
        assert.ok(reply.indexOf(SECRET) < 0);
    });
    it('connect without password (open network) passes null', async () => {
        await send(socket, JSON.stringify({ op: 'connect', ssid: 'Cafe' }) + '\n');
        assert.deepStrictEqual(adapter.calls[adapter.calls.length - 1], ['connect', 'Cafe', null]);
    });
    it('reconnect and forget{ssid} are relayed', async () => {
        assert.deepStrictEqual(JSON.parse(await send(socket, '{"op":"reconnect"}\n')).result, { joining: true });
        assert.deepStrictEqual(JSON.parse(await send(socket, '{"op":"forget","ssid":"Home"}\n')).result, { saved: false });
        assert.deepStrictEqual(adapter.calls[adapter.calls.length - 1], ['forget', 'Home']);
    });
    it('rejects unknown ops, malformed JSON and bad field types with fixed texts', async () => {
        assert.deepStrictEqual(JSON.parse(await send(socket, '{"op":"exec","command":"rm -rf /"}\n')), { error: 'Unknown Wi-Fi operation' });
        assert.deepStrictEqual(JSON.parse(await send(socket, '{"op":"__proto__"}\n')), { error: 'Unknown Wi-Fi operation' });
        assert.deepStrictEqual(JSON.parse(await send(socket, '[1,2]\n')), { error: 'Invalid Wi-Fi request' });
        assert.deepStrictEqual(JSON.parse(await send(socket, '{"op":"forget"}\n')), { error: 'Invalid Wi-Fi request' });
        assert.deepStrictEqual(JSON.parse(await send(socket, '{"op":"connect","ssid":"a","password":{"x":1}}\n')), { error: 'Invalid Wi-Fi request' });
        const garbage = await send(socket, 'not-json ' + SECRET + '\n');
        assert.deepStrictEqual(JSON.parse(garbage), { error: 'Invalid Wi-Fi request' });
        assert.ok(garbage.indexOf(SECRET) < 0);
    });
    it('adapter errors are returned without control characters', async () => {
        const reply = JSON.parse(await send(socket, JSON.stringify({ op: 'connect', ssid: 'fail', password: 'line1\nline2xx' }) + '\n'));
        assert.ok(/^join failed/.test(reply.error));
        assert.ok(!/[\x00-\x1f]/.test(reply.error));
    });
    it('destroys requests above 4096 bytes', async () => {
        const n = adapter.calls.length;
        assert.strictEqual(await send(socket, ['{"op":"status","pad":"' + 'a'.repeat(5000) + '"}\n']), '');
        assert.strictEqual(adapter.calls.length, n);
    });
    it('handles exactly one request per connection', async () => {
        const n = adapter.calls.length;
        const reply = await send(socket, '{"op":"status"}\n{"op":"reconnect"}\n');
        assert.strictEqual(reply.split('\n').filter(Boolean).length, 1);
        assert.strictEqual(adapter.calls.length, n + 1);
        assert.deepStrictEqual(adapter.calls[adapter.calls.length - 1], ['status']);
    });
    it('caps concurrent connections', () => {
        assert.strictEqual(server.maxConnections, 8);
    });
});

describe('wifi broker parse()', () => {
    it('returns only the allow-listed fields and clears the password on the parsed object', () => {
        assert.deepStrictEqual(serve.parse('{"op":"connect","ssid":"a","password":"12345678","x":1}'), { op: 'connect', ssid: 'a', password: '12345678' });
        assert.deepStrictEqual(serve.parse('{"op":"status","ssid":"ignored"}'), { op: 'status' });
        assert.deepStrictEqual(serve.parse('{"op":"forget","ssid":"Home"}'), { op: 'forget', ssid: 'Home' });
        assert.throws(() => serve.parse('null'), /Invalid Wi-Fi request/);
        assert.throws(() => serve.parse('{"op":1}'), /Invalid Wi-Fi request/);
        assert.throws(() => serve.parse('{"op":"toString"}'), /Unknown Wi-Fi operation/);
        assert.deepStrictEqual(Object.keys(serve.OPS).sort(), ['capabilities', 'connect', 'forget', 'reconnect', 'scan', 'status']);
    });
});

describe('wifi broker trustedModule()', () => {
    const fake = (real, st) => ({ realpathSync: () => real, lstatSync: () => Object.assign({ isFile: () => true, uid: 0, mode: 0o100644 }, st) });
    const R = '/var/opt/mgu-lampa';
    it('accepts a root-owned file inside <root>/versions/', () => {
        assert.strictEqual(serve.trustedModule('x', R, fake(R + '/versions/0.1.0/backend/peer_uid.node')), R + '/versions/0.1.0/backend/peer_uid.node');
    });
    it('rejects files outside the versioned tree, not root-owned, or writable by others', () => {
        assert.throws(() => serve.trustedModule('x', R, fake('/tmp/peer_uid.node')), /Untrusted/);
        assert.throws(() => serve.trustedModule('x', R, fake(R + '/versions/0.1.0/p.node', { uid: 3917 })), /Untrusted/);
        assert.throws(() => serve.trustedModule('x', R, fake(R + '/versions/0.1.0/p.node', { mode: 0o100664 })), /Untrusted/);
        assert.throws(() => serve.trustedModule('x', R, fake(R + '/versions/0.1.0/p.node', { isFile: () => false })), /Untrusted/);
    });
});
