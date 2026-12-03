'use strict';
const { describe, it, assert } = require('./run');
const KeyQueue = require('../src/frontend/key_queue');

function deferredSender() {
    const sent = [], pending = [];
    const send = name => new Promise((resolve, reject) => { sent.push(name); pending.push({ resolve, reject }); });
    const release = err => { const p = pending.shift(); if (p) err ? p.reject(err) : p.resolve(); return new Promise(r => setImmediate(r)); };
    return { send, sent, release, pending };
}

describe('key_queue', () => {
    it('runs one key at a time, in order', async () => {
        const s = deferredSender(), q = new KeyQueue(s.send);
        q.push('ArrowDown'); q.push('ArrowDown', 'rotate'); q.push('Enter', 'press');
        assert.deepStrictEqual(s.sent, ['ArrowDown']);
        assert.strictEqual(q.pending, 2);
        await s.release();
        assert.deepStrictEqual(s.sent, ['ArrowDown', 'ArrowDown']);
        await s.release(); await s.release();
        assert.deepStrictEqual(s.sent, ['ArrowDown', 'ArrowDown', 'Enter']);
        await q.idle();
        assert.strictEqual(q.busy, false);
    });
    it('continues after a failed key and reports the error', async () => {
        const errors = [], s = deferredSender(), q = new KeyQueue(s.send, { onError: (e, k) => errors.push(k + ':' + e.message) });
        q.push('ArrowUp'); q.push('Enter', 'press');
        await s.release(new Error('boom'));
        assert.deepStrictEqual(errors, ['ArrowUp:boom']);
        assert.deepStrictEqual(s.sent, ['ArrowUp', 'Enter']);
        await s.release();
    });
    it('a synchronous throw in send does not stall the queue', async () => {
        let n = 0;
        const q = new KeyQueue(() => { n++; if (n === 1) throw new Error('sync'); return Promise.resolve(); });
        q.push('A'); q.push('B');
        await q.idle();
        assert.strictEqual(n, 2);
    });
    it('overflow drops the oldest rotation, never a press', async () => {
        const s = deferredSender(), q = new KeyQueue(s.send, { max: 4 });
        q.push('X', 'rotate');                     // in flight
        q.push('R1'); q.push('P1', 'press'); q.push('R2'); q.push('R3');
        q.push('R4');                              // full: drops R1
        assert.deepStrictEqual(q.queue.map(i => i.key), ['P1', 'R2', 'R3', 'R4']);
        q.push('P2', 'press');                     // drops R2
        q.push('P3', 'press');                     // drops R3
        q.push('P4', 'press');                     // drops R4
        q.push('P5', 'press');                     // only presses left: exceeds the cap
        assert.deepStrictEqual(q.queue.map(i => i.key), ['P1', 'P2', 'P3', 'P4', 'P5']);
        assert.strictEqual(q.push('R5'), false);   // a rotation cannot push out presses
        q.push('T1', 'tilt');                      // a tilt cannot either
        assert.deepStrictEqual(q.queue.map(i => i.key), ['P1', 'P2', 'P3', 'P4', 'P5']);
        assert.ok(q.dropped >= 6);
        while (s.pending.length) await s.release();
        assert.deepStrictEqual(s.sent, ['X', 'P1', 'P2', 'P3', 'P4', 'P5']);
    });
    it('a tilt pushes out rotations first, then the oldest tilt', () => {
        const s = deferredSender(), q = new KeyQueue(s.send, { max: 2 });
        q.push('X');
        q.push('T1', 'tilt'); q.push('R1');
        q.push('T2', 'tilt');
        assert.deepStrictEqual(q.queue.map(i => i.key), ['T1', 'T2']);
        q.push('T3', 'tilt');
        assert.deepStrictEqual(q.queue.map(i => i.key), ['T2', 'T3']);
    });
    it('cancel() and a generation change drop the waiting keys', async () => {
        const errors = [], s = deferredSender(), q = new KeyQueue(s.send, { onError: e => errors.push(e) });
        q.setGeneration(1);
        q.push('A'); q.push('B'); q.push('C');
        q.setGeneration(1);                        // same generation: nothing happens
        assert.strictEqual(q.pending, 2);
        q.setGeneration(2);
        assert.strictEqual(q.pending, 0);
        await s.release(new Error('stale'));       // error of a cancelled key is not reported
        assert.deepStrictEqual(errors, []);
        assert.deepStrictEqual(s.sent, ['A']);
        q.push('D');
        q.cancel();
        await s.release();
        q.push('E');
        assert.deepStrictEqual(s.sent, ['A', 'D', 'E']);
        await s.release();
        await q.idle();
    });
    it('rejects bad input', () => {
        assert.throws(() => new KeyQueue());
        const q = new KeyQueue(() => Promise.resolve());
        assert.strictEqual(q.push(''), false);
        assert.strictEqual(q.push(null), false);
    });
});
