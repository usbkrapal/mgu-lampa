'use strict';
const { describe, it, assert } = require('./run');
const axisFor = require('../src/frontend/axis');
const { keysFor, lampaEffect } = axisFor;
const Rotary = require('../src/frontend/rotary');
const TouchBridge = require('../src/frontend/touch_bridge');

const keys = list => list.map(k => k.key);

describe('axis', () => {
    it('auto: horizontal for line/head/player controllers, vertical otherwise', () => {
        for (const n of ['items_line', 'extensions_line', 'head', 'player', 'player_panel', 'player_footer', 'player_rewind', 'full_start'])
            assert.strictEqual(axisFor(n, 'auto'), 'horizontal', n);
        for (const n of ['content', 'menu', 'settings', 'settings_component', 'select', 'modal', 'keybord', 'search_results', '', undefined, 'unknown'])
            assert.strictEqual(axisFor(n, 'auto'), 'vertical', String(n));
    });
    it('a vertical/horizontal setting wins; unknown settings behave as auto', () => {
        assert.strictEqual(axisFor('items_line', 'vertical'), 'vertical');
        assert.strictEqual(axisFor('menu', 'horizontal'), 'horizontal');
        assert.strictEqual(axisFor('items_line', 'bogus'), 'horizontal');
        assert.strictEqual(axisFor('menu'), 'vertical');
    });
});

describe('keys', () => {
    it('rotation -> arrows along the axis, capped at 8 per burst', () => {
        assert.deepStrictEqual(keys(keysFor({ rotate: 2 }, 'vertical')), ['ArrowDown', 'ArrowDown']);
        assert.deepStrictEqual(keys(keysFor({ rotate: -1 }, 'vertical')), ['ArrowUp']);
        assert.deepStrictEqual(keys(keysFor({ rotate: 1 }, 'horizontal')), ['ArrowRight']);
        assert.deepStrictEqual(keys(keysFor({ rotate: -3 }, 'horizontal')), ['ArrowLeft', 'ArrowLeft', 'ArrowLeft']);
        assert.strictEqual(keysFor({ rotate: 16 }, 'vertical').length, 8);
        assert.strictEqual(keysFor({ rotate: -12 }, 'horizontal').length, 8);
        assert.ok(keysFor({ rotate: 3 }, 'vertical').every(k => k.kind === 'rotate'));
    });
    it('tilt -> arrow, short press -> Enter, long press -> Escape', () => {
        assert.deepStrictEqual(keysFor({ tilt: 'up' }, 'horizontal'), [{ key: 'ArrowUp', kind: 'tilt' }]);
        assert.deepStrictEqual(keys(keysFor({ tilt: 'down' })), ['ArrowDown']);
        assert.deepStrictEqual(keys(keysFor({ tilt: 'left' })), ['ArrowLeft']);
        assert.deepStrictEqual(keys(keysFor({ tilt: 'right' })), ['ArrowRight']);
        assert.deepStrictEqual(keysFor({ press: 'short' }), [{ key: 'Enter', kind: 'press' }]);
        assert.deepStrictEqual(keysFor({ press: 'long' }), [{ key: 'Escape', kind: 'press' }]);
        assert.deepStrictEqual(keysFor({}), []);
        assert.deepStrictEqual(keysFor(null), []);
        assert.deepStrictEqual(keysFor({ rotate: 0 }), []);
    });
    it('rotary samples through the whole chain', () => {
        const out = [], r = new Rotary(e => { out.push.apply(out, keys(keysFor(e, axisFor('items_line', 'auto')))); });
        const S = (k, pb) => ({ frontRotaryEncoderOperation: k, frontRotaryEncoderPushButton: pb || 0, frontRotaryEncoderDeflection: 0 });
        r.feed(S(0)); r.feed(S(2)); r.feed(S(2, 1)); r.feed(S(2, 0)); r.feed(S(2, 2)); r.feed(S(2, 0));
        assert.deepStrictEqual(out, ['ArrowRight', 'ArrowRight', 'Enter', 'Escape']);
    });
});

describe('lampa events', () => {
    it('root-back -> mode home; controller/ready/player', () => {
        assert.deepStrictEqual(lampaEffect({ type: 'root-back' }), { mode: 'home' });
        assert.deepStrictEqual(lampaEffect({ type: 'controller', name: 'items_line' }), { controller: 'items_line' });
        assert.strictEqual(lampaEffect({ type: 'controller', name: 'x'.repeat(100) }).controller.length, 40);
        assert.deepStrictEqual(lampaEffect({ type: 'ready' }), { ready: true });
        assert.deepStrictEqual(lampaEffect({ type: 'player', state: 'start' }), { player: true });
        assert.deepStrictEqual(lampaEffect({ type: 'player', state: 'destroy' }), { player: false });
        assert.deepStrictEqual(lampaEffect({ type: 'weird' }), {});
        assert.deepStrictEqual(lampaEffect(null), {});
    });
});

describe('touch bridge', () => {
    function setup(extra) {
        const calls = [], kit = [];
        const display = { pageTargets: [{ x: 1400, y: 500, w: 150, h: 60 }], _touch: function (p, x, y) { kit.push([p, x, y]); } };
        let token = 'a', active = true;
        const opts = Object.assign({
            active: () => active,
            page: () => ({ x: 0, y: 0, w: 1600, h: 600 }),
            viewport: () => ({ width: 1280, height: 480 }),
            token: () => token,
            tap: (x, y) => calls.push(['tap', x, y]),
            scroll: (dy, o) => calls.push(['scroll', dy, o])
        }, extra || {});
        const bridge = TouchBridge.install(display, opts);
        return { display, calls, kit, bridge, setToken: t => { token = t; }, setActive: a => { active = a; } };
    }
    it('a short touch taps at the scaled CSS point', () => {
        const t = setup();
        t.display._touch(1, 800, 300); t.display._touch(2, 805, 302); t.display._touch(3, 805, 302);
        assert.deepStrictEqual(t.calls, [['tap', 644, 241.6]]);
        assert.deepStrictEqual(t.kit, []);
    });
    it('a drag scrolls (inverted, scaled) and does not tap', () => {
        const t = setup();
        t.display._touch(1, 800, 300); t.display._touch(2, 800, 250); t.display._touch(3, 800, 250);
        assert.strictEqual(t.calls.length, 1);
        assert.strictEqual(t.calls[0][0], 'scroll');
        assert.strictEqual(t.calls[0][1], 40);
        assert.deepStrictEqual(t.calls[0][2], { x: 640, y: 240, deltaX: 0 });
    });
    it('with touch(): a drag becomes touch start/moves/end at CSS px, no wheel, no tap', () => {
        const t = setup({ touch: (p, x, y) => t.calls.push(['touch', p, x, y]) });
        t.display._touch(1, 800, 300); t.display._touch(2, 805, 302);
        assert.deepStrictEqual(t.calls, [], 'below 12 px nothing is sent');
        t.display._touch(2, 700, 304); t.display._touch(2, 600, 290); t.display._touch(3, 600, 290);
        assert.deepStrictEqual(t.calls, [
            ['touch', 'start', 640, 240], ['touch', 'move', 560, 240], ['touch', 'move', 480, 240], ['touch', 'end', undefined, undefined]]);
    });
    it('touch drags lock to the axis the finger started on', () => {
        const t = setup({ touch: (p, x, y) => t.calls.push(['touch', p, x, y]) });
        t.display._touch(1, 800, 300); t.display._touch(2, 790, 250); t.display._touch(2, 830, 150); t.display._touch(3, 830, 150);
        assert.deepStrictEqual(t.calls.map(c => [c[1], c[2], c[3]]), [['start', 640, 240], ['move', 640, 200], ['move', 640, 120], ['end', undefined, undefined]]);
    });
    it('drag() false keeps the wheel fallback (older backend without the touch op)', () => {
        const t = setup({ drag: () => false, touch: (p, x, y) => t.calls.push(['touch', p, x, y]) });
        t.display._touch(1, 800, 300); t.display._touch(2, 800, 250); t.display._touch(3, 800, 250);
        assert.deepStrictEqual(t.calls.map(c => c[0]), ['scroll']);
    });
    it('a touch drag that is aborted (page changed, reset, new finger) is cancelled', () => {
        const t = setup({ touch: (p, x, y) => t.calls.push(['touch', p]) });
        t.display._touch(1, 800, 300); t.display._touch(2, 800, 200); t.setToken('b'); t.display._touch(2, 800, 150); t.display._touch(3, 800, 150);
        assert.deepStrictEqual(t.calls.map(c => c[1]), ['start', 'move', 'cancel']);
        t.setToken('a'); t.calls.length = 0;
        t.display._touch(1, 800, 300); t.display._touch(2, 800, 200); t.bridge.reset();
        t.display._touch(1, 800, 300); t.display._touch(2, 800, 200); t.display._touch(1, 800, 300);
        assert.deepStrictEqual(t.calls.map(c => c[1]), ['start', 'move', 'cancel', 'start', 'move', 'cancel']);
    });
    it('shell targets, inactive mode and a changed page go to the kit / abort', () => {
        const t = setup();
        t.display._touch(1, 1450, 520); t.display._touch(3, 1450, 520);
        assert.strictEqual(t.kit.length, 2);
        t.setActive(false);
        t.display._touch(1, 100, 100);
        assert.strictEqual(t.kit.length, 3);
        t.setActive(true);
        t.display._touch(1, 100, 100); t.setToken('b'); t.display._touch(3, 100, 100);
        assert.deepStrictEqual(t.calls, []);
        assert.strictEqual(t.kit.length, 3);
        t.bridge.uninstall();
        t.display._touch(1, 100, 100);
        assert.strictEqual(t.kit.length, 4);
    });
});
