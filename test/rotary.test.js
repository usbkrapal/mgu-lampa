'use strict';
const { describe, it, assert } = require('./run');
const Rotary = require('../src/frontend/rotary');

const S = (k, pb, df) => ({ frontRotaryEncoderOperation: k, frontRotaryEncoderPushButton: pb || 0, frontRotaryEncoderDeflection: df || 0 });

describe('rotary', () => {
    it('reports rotation deltas, including wraparound 65535 -> 0', () => {
        const r = new Rotary();
        assert.deepStrictEqual(r.feed(S(100)), []);
        assert.deepStrictEqual(r.feed(S(103)), [{ rotate: 3 }]);
        assert.deepStrictEqual(r.feed(S(101)), [{ rotate: -2 }]);
        r.feed(S(65534));                                   // |d| > 16: counter reset, ignored
        assert.deepStrictEqual(r.feed(S(1)), [{ rotate: 3 }]);
        assert.deepStrictEqual(r.feed(S(65535)), [{ rotate: -2 }]);
    });
    it('ignores jumps larger than 16 (counter reset)', () => {
        const r = new Rotary();
        r.feed(S(10));
        assert.deepStrictEqual(r.feed(S(30)), []);
        assert.deepStrictEqual(r.feed(S(31)), [{ rotate: 1 }]);
        assert.deepStrictEqual(r.feed(S(15)), [{ rotate: -16 }]);
    });
    it('ignores invalid samples (15/15, non-integers, garbage)', () => {
        const r = new Rotary();
        r.feed(S(10));
        assert.deepStrictEqual(r.feed(S(12, 15, 15)), []);
        assert.deepStrictEqual(r.feed(S(12.5)), []);
        assert.deepStrictEqual(r.feed(S(-1)), []);
        assert.deepStrictEqual(r.feed(S(70000)), []);
        assert.deepStrictEqual(r.feed(null), []);
        assert.deepStrictEqual(r.feed('x'), []);
        assert.deepStrictEqual(r.feed({ frontRotaryEncoderOperation: 11 }), []);
        assert.deepStrictEqual(r.feed(S(11)), [{ rotate: 1 }]);   // compared with the last VALID sample (10)
    });
    it('emits tilt on a change of direction only', () => {
        const r = new Rotary();
        assert.deepStrictEqual(r.feed(S(0, 0, 1)), [{ tilt: 'up' }]);
        assert.deepStrictEqual(r.feed(S(0, 0, 2)), []);        // short -> long push, same direction
        assert.deepStrictEqual(r.feed(S(0, 0, 4)), [{ tilt: 'right' }]);
        assert.deepStrictEqual(r.feed(S(0, 0, 0)), []);
        assert.deepStrictEqual(r.feed(S(0, 0, 4)), [{ tilt: 'right' }]);
        assert.deepStrictEqual(r.feed(S(0, 0, 0)), []);
        assert.deepStrictEqual(r.feed(S(0, 0, 8)), [{ tilt: 'down' }]);
        assert.deepStrictEqual(r.feed(S(0, 0, 11)), [{ tilt: 'left' }]);
    });
    it('short press fires on release', () => {
        const r = new Rotary();
        r.feed(S(0));
        assert.deepStrictEqual(r.feed(S(0, 1)), []);
        assert.deepStrictEqual(r.feed(S(0, 1)), []);
        assert.deepStrictEqual(r.feed(S(0, 0)), [{ press: 'short' }]);
        assert.deepStrictEqual(r.feed(S(0, 0)), []);
    });
    it('long press fires once while held and suppresses the short press', () => {
        const r = new Rotary();
        r.feed(S(0));
        assert.deepStrictEqual(r.feed(S(0, 1)), []);
        assert.deepStrictEqual(r.feed(S(0, 2)), [{ press: 'long' }]);
        assert.deepStrictEqual(r.feed(S(0, 2)), []);
        assert.deepStrictEqual(r.feed(S(0, 1)), []);
        assert.deepStrictEqual(r.feed(S(0, 0)), []);
        // next hold is independent
        r.feed(S(0, 1));
        assert.deepStrictEqual(r.feed(S(0, 0)), [{ press: 'short' }]);
    });
    it('accepts a long press without a prior short level', () => {
        const r = new Rotary();
        r.feed(S(0));
        assert.deepStrictEqual(r.feed(S(0, 2)), [{ press: 'long' }]);
        assert.deepStrictEqual(r.feed(S(0, 0)), []);
    });
    it('maps kit/HMI enum names to numbers', () => {
        const r = new Rotary();
        const N = (k, pb, df) => ({ frontRotaryEncoderOperation: k, frontRotaryEncoderPushButton: pb, frontRotaryEncoderDeflection: df });
        r.feed(N(5, 'KEINE_BETAETIGUNG', 'MITTELSTELLUNG'));
        assert.deepStrictEqual(r.feed(N(5, 'KEINE_BETAETIGUNG', 'NORD_KURZ_GEDRUECKT')), [{ tilt: 'up' }]);
        assert.deepStrictEqual(r.feed(N(5, 'KEINE_BETAETIGUNG', 'WEST_LANG')), [{ tilt: 'left' }]);
        assert.deepStrictEqual(r.feed(N(5, 'DREHGEBER_KURZ_GEDRUECKT', 'MITTELSTELLUNG')), []);
        assert.deepStrictEqual(r.feed(N(5, 'DREHGEBER_LANG_GEDRUECKT', 'MITTELSTELLUNG')), [{ press: 'long' }]);
        assert.deepStrictEqual(r.feed(N(5, 'KEINE_BETAETIGUNG', 'MITTELSTELLUNG')), []);
        assert.deepStrictEqual(r.feed(N('7', 'KEINE_BETAETIGUNG', 'SUED_KURZ_GEDRUECKT')), [{ tilt: 'down' }, { rotate: 2 }]);
        assert.deepStrictEqual(r.feed(N(7, 'UNBEKANNT', 0)), []);
    });
    it('calls emit for each event and reset() forgets the hold and the counter', () => {
        const seen = [], r = new Rotary(e => seen.push(e));
        r.feed(S(0)); r.feed(S(2)); r.feed(S(2, 1));
        r.reset();
        assert.deepStrictEqual(r.feed(S(9, 0)), []);        // no delta, no short press after reset
        assert.deepStrictEqual(seen, [{ rotate: 2 }]);
    });
    it('time fallback: a level-1 hold of longMs fires one long press and no short press', () => {
        let t = 1000;
        const r = new Rotary(null, { now: () => t });
        r.feed(S(0, 0));
        assert.deepStrictEqual(r.feed(S(0, 1)), []);
        t += 799; assert.deepStrictEqual(r.poll(), []);
        t += 1; assert.deepStrictEqual(r.poll(), [{ press: 'long' }]);
        t += 500; assert.deepStrictEqual(r.poll(), []);
        assert.deepStrictEqual(r.feed(S(0, 2)), [], 'a later level 2 does not repeat it');
        assert.deepStrictEqual(r.feed(S(0, 0)), [], 'release: no short press');
        assert.deepStrictEqual(r.feed(S(0, 1)), []);
        t += 200;
        assert.deepStrictEqual(r.feed(S(0, 0)), [{ press: 'short' }]);
        assert.deepStrictEqual(r.poll(), []);
        assert.strictEqual(Rotary.LONG_MS, 800);
    });
});
