'use strict';
// key_queue.js - serial, bounded queue of browser key presses (ARCHITECTURE §4.3).
//   const q = new KeyQueue(name => client.key(name), {max: 16, onError});
//   q.push('ArrowDown', 'rotate'); q.push('Enter', 'press');
//   q.cancel();                 // on navigation / blocked
//   q.setGeneration(g);         // cancels when the backend generation changes
// One send() in flight at a time, FIFO. When more than `max` keys wait, the oldest
// rotation (then the oldest tilt) is dropped; a press is never dropped.

class KeyQueue {
    constructor(send, opts) {
        if (typeof send !== 'function') throw new TypeError('KeyQueue needs send(name)');
        opts = opts || {};
        this.send = send;
        this.max = opts.max > 0 ? opts.max : 16;
        this.onError = typeof opts.onError === 'function' ? opts.onError : null;
        this.queue = [];
        this.busy = false;
        this.epoch = 0;
        this.generation = null;
        this.dropped = 0;
        this.sent = 0;
        this._idle = [];
    }
    get pending() { return this.queue.length; }
    push(key, kind) {
        if (typeof key !== 'string' || !key) return false;
        kind = kind === 'press' || kind === 'tilt' ? kind : 'rotate';
        if (this.queue.length >= this.max && !this._makeRoom(kind)) { this.dropped++; return false; }
        this.queue.push({ key: key, kind: kind });
        this._pump();
        return true;
    }
    _makeRoom(kind) {
        for (const victim of ['rotate', 'tilt']) {
            for (let i = 0; i < this.queue.length; i++) {
                if (this.queue[i].kind === victim) { this.queue.splice(i, 1); this.dropped++; return true; }
            }
            if (victim === kind) return false;   // nothing older of a lower class: drop the new one
        }
        return kind === 'press';                 // only presses wait: a press may exceed the cap
    }
    cancel() {
        this.dropped += this.queue.length;
        this.queue = [];
        this.epoch++;
        if (!this.busy) this._settle();
    }
    setGeneration(g) {
        if (this.generation !== null && g !== this.generation) this.cancel();
        this.generation = g;
    }
    // Resolves when nothing is queued or in flight (tests, shutdown).
    idle() {
        if (!this.busy && !this.queue.length) return Promise.resolve();
        return new Promise(resolve => this._idle.push(resolve));
    }
    _settle() {
        const list = this._idle;
        this._idle = [];
        for (const fn of list) fn();
    }
    _pump() {
        if (this.busy) return;
        const item = this.queue.shift();
        if (!item) { this._settle(); return; }
        this.busy = true;
        const epoch = this.epoch;
        const done = err => {
            this.busy = false;
            if (err && epoch === this.epoch && this.onError) { try { this.onError(err, item.key); } catch (e) { /* ignore */ } }
            this._pump();
        };
        let p;
        try { p = this.send(item.key); this.sent++; } catch (e) { done(e); return; }
        Promise.resolve(p).then(() => done(null), done);
    }
}

module.exports = KeyQueue;
