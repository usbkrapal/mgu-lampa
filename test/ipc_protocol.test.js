'use strict';
// Channel framing: [u32 type][u32 len] LE; type 1 JSON <= 512 KiB, type 2 frame <= 4 MiB.
// Adapted from mgu-browser test/ipc.test.js (MIT).
const assert = require('assert'), { PassThrough } = require('stream');
const { describe, it } = require('./run');
const Channel = require('../src/shared/ipc_protocol');

function header(type, length) { const h = Buffer.alloc(8); h.writeUInt32LE(type, 0); h.writeUInt32LE(length, 4); return h; }

function fakeSocket() {
    const s = { writes: [], destroyed: false, corked: 0, handlers: {},
        on(ev, fn) { this.handlers[ev] = fn; return this; },
        write(b) { this.writes.push(Buffer.from(b)); return true; },
        cork() { this.corked++; }, uncork() { this.corked--; },
        destroy() { this.destroyed = true; } };
    return s;
}

describe('ipc_protocol Channel', () => {
    it('reassembles split header and body', () => {
        const socket = new PassThrough(), c = new Channel(socket);
        let got;
        c.on('json', v => { got = v; });
        const body = Buffer.from('{"op":"state","allowed":false}'), h = header(1, body.length);
        socket.write(h.slice(0, 3));
        socket.write(Buffer.concat([h.slice(3), body]));
        assert.strictEqual(got.allowed, false);
        assert.strictEqual(got.op, 'state');
    });
    it('destroys the socket on an oversize JSON message', () => {
        const socket = new PassThrough(), c = new Channel(socket);
        c.on('json', () => assert.fail('must not parse'));
        socket.write(header(1, Channel.MAX_JSON + 1));
        assert.strictEqual(socket.destroyed, true);
    });
    it('destroys the socket on an oversize frame (> 4 MiB)', () => {
        const socket = new PassThrough();
        new Channel(socket);
        socket.write(header(2, 4 * 1024 * 1024 + 1));
        assert.strictEqual(socket.destroyed, true);
    });
    it('destroys the socket on type 0, unknown types and zero length', () => {
        for (const h of [header(0, 4), header(3, 4), header(1, 0)]) {
            const socket = new PassThrough();
            new Channel(socket);
            socket.write(h);
            assert.strictEqual(socket.destroyed, true);
        }
    });
    it('destroys the socket on invalid JSON', () => {
        const socket = new PassThrough();
        new Channel(socket);
        const body = Buffer.from('{nope');
        socket.write(Buffer.concat([header(1, body.length), body]));
        assert.strictEqual(socket.destroyed, true);
    });
    it('receives a large frame in many parts followed by JSON in the same chunk', () => {
        const socket = new PassThrough(), c = new Channel(socket);
        let frame, message;
        c.on('frame', b => { frame = b; });
        c.on('json', m => { message = m; });
        const pixels = Buffer.alloc(1280 * 384 * 4, 117);
        socket.write(header(2, pixels.length));
        for (let i = 0; i < pixels.length; i += 17003) socket.write(pixels.slice(i, i + 17003));
        const text = Buffer.from('{"ready":true}');
        socket.write(Buffer.concat([header(1, text.length), text]));
        assert.ok(frame.equals(pixels));
        assert.strictEqual(message.ready, true);
        assert.strictEqual(c.body, null);
    });
    it('parses two messages delivered in one chunk', () => {
        const socket = new PassThrough(), c = new Channel(socket), got = [];
        c.on('json', m => got.push(m.n));
        const a = Buffer.from('{"n":1}'), b = Buffer.from('{"n":2}');
        socket.write(Buffer.concat([header(1, a.length), a, header(1, b.length), b]));
        assert.deepStrictEqual(got, [1, 2]);
    });
    it('emits closed when the socket closes', () => {
        const s = fakeSocket(), c = new Channel(s);
        let closed = false;
        c.on('closed', () => { closed = true; });
        s.handlers.close();
        assert.strictEqual(closed, true);
    });
    it('sendParts writes header then parts without concatenation, corked', () => {
        const s = fakeSocket(), c = new Channel(s);
        assert.strictEqual(c.sendParts(2, [Buffer.from('ab'), Buffer.alloc(0), Buffer.from('cde')]), true);
        assert.strictEqual(s.writes.length, 3);
        assert.strictEqual(s.writes[0].readUInt32LE(0), 2);
        assert.strictEqual(s.writes[0].readUInt32LE(4), 5);
        assert.strictEqual(Buffer.concat(s.writes.slice(1)).toString(), 'abcde');
        assert.strictEqual(s.corked, 0);
    });
    it('json() frames type 1 and replaces oversize replies by an error', () => {
        const s = fakeSocket(), c = new Channel(s);
        c.json({ id: 7, result: 'x'.repeat(Channel.MAX_JSON) });
        const body = JSON.parse(s.writes[1].toString());
        assert.strictEqual(s.writes[0].readUInt32LE(0), 1);
        assert.strictEqual(body.id, 7);
        assert.ok(body.error);
        s.writes = [];
        c.json({ event: 'tabs', value: 'x'.repeat(Channel.MAX_JSON) });
        assert.strictEqual(JSON.parse(s.writes[1].toString()).event, 'fault');
    });
    it('send on a destroyed socket returns false', () => {
        const s = fakeSocket(), c = new Channel(s);
        s.destroyed = true;
        assert.strictEqual(c.send(1, Buffer.from('{}')), false);
        assert.strictEqual(s.writes.length, 0);
    });
    it('round-trips through a real socket pair', done => {
        const net = require('net');
        const server = net.createServer(sock => {
            const ch = new Channel(sock);
            ch.on('json', m => ch.json({ echo: m.op }));
        });
        server.listen(0, '127.0.0.1', () => {
            const client = net.connect(server.address().port, '127.0.0.1', () => {
                const ch = new Channel(client);
                ch.on('json', m => {
                    try { assert.strictEqual(m.echo, 'ping'); } catch (e) { return done(e); }
                    client.destroy();
                    server.close(() => done());
                });
                ch.json({ op: 'ping' });
            });
        });
    });
});
