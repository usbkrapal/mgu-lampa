'use strict';
// src/backend/lampa_bridge.js (payload allow-list) and src/backend/lampa_inject.js
// (BrowserSession mixin: binding install + event dispatch).
const assert = require('assert'), EventEmitter = require('events');
const { describe, it } = require('./run');
const Bridge = require('../src/backend/lampa_bridge');
const Inject = require('../src/backend/lampa_inject');
const Bootstrap = require('../src/backend/lampa_bootstrap');

const P = v => Bridge.parse(JSON.stringify(v));

describe('lampa_bridge.parse', () => {
    it('accepts every allowed hint and normalises it', () => {
        assert.deepStrictEqual(P({ type: 'ready', extra: 1 }), { type: 'ready' });
        assert.deepStrictEqual(P({ type: 'root-back' }), { type: 'root-back' });
        assert.deepStrictEqual(P({ type: 'storage-error', why: 'x' }), { type: 'storage-error' });
        assert.deepStrictEqual(P({ type: 'controller', name: 'items_line' }), { type: 'controller', name: 'items_line' });
        assert.deepStrictEqual(P({ type: 'controller', name: 'player-loading' }), { type: 'controller', name: 'player-loading' });
        assert.deepStrictEqual(P({ type: 'boot-timeout', noNetwork: true }), { type: 'boot-timeout', noNetwork: true });
        assert.deepStrictEqual(P({ type: 'boot-timeout', noNetwork: 'yes' }), { type: 'boot-timeout', noNetwork: false });
        assert.deepStrictEqual(P({ type: 'player', state: 'start' }), { type: 'player', state: 'start' });
        assert.deepStrictEqual(P({ type: 'player', state: 'destroy' }), { type: 'player', state: 'destroy' });
        assert.deepStrictEqual(P({ type: 'codec', video: true, audio: 'x', src: 'http://a' }), { type: 'codec', video: true, audio: false });
        assert.deepStrictEqual(P({ type: 'codec', audio: true }), { type: 'codec', video: false, audio: true });
        assert.strictEqual(P({ type: 'codec', video: 1, audio: 'yes' }), null, 'nothing to report');
    });
    it('reports an unusable controller name as empty', () => {
        for (const name of ['Content', 'a b', '', 'x'.repeat(41), '<script>', 'menu\n', 5, null]) {
            assert.deepStrictEqual(P({ type: 'controller', name: name }), { type: 'controller', name: '' }, String(name));
        }
        assert.deepStrictEqual(P({ type: 'controller', name: 'x'.repeat(40) }).name, 'x'.repeat(40));
    });
    it('drops unknown types, bad player states, non-objects and bad JSON', () => {
        for (const v of [{ type: 'navigate', url: 'http://evil' }, { type: 'player', state: 'pause' }, { type: 5 }, {}, [], [{ type: 'ready' }], 'ready', 1, null, true]) {
            assert.strictEqual(P(v), null, JSON.stringify(v));
        }
        for (const raw of ['', '{', 'undefined', '{"type":"ready"', undefined, null, 42, { type: 'ready' }]) assert.strictEqual(Bridge.parse(raw), null, String(raw));
    });
    it('enforces the 1 KiB cap in UTF-8 bytes', () => {
        const pad = n => JSON.stringify({ type: 'ready', pad: 'x'.repeat(n) });
        const fits = pad(1024 - pad(0).length);
        assert.strictEqual(Buffer.byteLength(fits), 1024);
        assert.deepStrictEqual(Bridge.parse(fits), { type: 'ready' });
        assert.strictEqual(Bridge.parse(pad(1025 - pad(0).length)), null);
        const cyr = JSON.stringify({ type: 'ready', pad: 'я'.repeat(510) });
        assert.ok(cyr.length <= 1024 && Buffer.byteLength(cyr) > 1024);
        assert.strictEqual(Bridge.parse(cyr), null);
    });
});

function fakePipe() {
    const calls = [];
    return {
        calls: calls, failEvaluate: null,
        send(method, params, session) {
            calls.push({ method: method, params: params, session: session });
            if (method === 'Runtime.evaluate' && this.failEvaluate) return Promise.reject(new Error(this.failEvaluate));
            return Promise.resolve({});
        }
    };
}
function fakeSession() {
    const s = new EventEmitter();
    Object.assign(s, Inject);
    s.session = 'S1';
    s.tabs = [{ id: 'tab-1', session: 'S1', mainFrame: 'F1', url: 'http://lampa.mx/' }];
    s.events = [];
    s.on('lampa', m => s.events.push(m));
    return s;
}
const called = (payload, sessionId, name, contextId) => ({ method: 'Runtime.bindingCalled', sessionId: sessionId === undefined ? 'S1' : sessionId, params: { name: name || 'mguLampaBridge', payload: payload, executionContextId: contextId || 1 } });
const context = (id, frameId, origin, isDefault, sessionId) => ({ method: 'Runtime.executionContextCreated', sessionId: sessionId || 'S1', params: { context: { id: id, origin: origin, auxData: { isDefault: isDefault !== false, frameId: frameId } } } });
function lampaPage(s) { assert.strictEqual(s.lampaEvent(context(1, 'F1', 'http://lampa.mx')), false, 'context events are not consumed'); return s; }

describe('lampa_inject mixin', () => {
    it('installLampa adds the binding, the new-document script and evaluates it now', async () => {
        const s = fakeSession(), pipe = fakePipe();
        await s.installLampa('T1', pipe);
        assert.deepStrictEqual(pipe.calls.map(c => c.method), ['Runtime.addBinding', 'Page.addScriptToEvaluateOnNewDocument', 'Runtime.evaluate']);
        assert.ok(pipe.calls.every(c => c.session === 'T1'));
        assert.deepStrictEqual(pipe.calls[0].params, { name: 'mguLampaBridge' });
        assert.strictEqual(pipe.calls[1].params.source, Bootstrap.build());
        assert.strictEqual(pipe.calls[2].params.expression, Bootstrap.build());
    });
    it('installLampa ignores a missing execution context but surfaces other errors', async () => {
        const s = fakeSession(), pipe = fakePipe();
        pipe.failEvaluate = 'Cannot find default execution context';
        await s.installLampa('T1', pipe);
        pipe.failEvaluate = 'Target closed';
        let error = null;
        try { await s.installLampa('T1', pipe); } catch (e) { error = e; }
        assert.ok(error && /Target closed/.test(error.message));
    });
    it('lampaLocale seeds the language into later bootstraps', async () => {
        const s = fakeSession(), pipe = fakePipe();
        assert.deepStrictEqual(s.lampaLocale('ru-RU'), { language: 'ru' });
        await s.installLampa('T1', pipe);
        assert.strictEqual(pipe.calls[1].params.source, Bootstrap.build(Bootstrap.config({ locale: 'ru-RU' })));
        assert.deepStrictEqual(s.lampaLocale('de-DE'), { language: 'en' });
        assert.throws(() => s.lampaLocale('x'), /locale/);
        assert.throws(() => s.lampaLocale(5), /locale/);
    });
    it('lampaEvent emits validated hints from the selected tab only', () => {
        const s = lampaPage(fakeSession());
        assert.strictEqual(s.lampaEvent(called(JSON.stringify({ type: 'controller', name: 'menu' }))), true);
        assert.strictEqual(s.lampaEvent(called(JSON.stringify({ type: 'root-back' }), 'S2')), true, 'consumed, not emitted');
        assert.strictEqual(s.lampaEvent(called(JSON.stringify({ type: 'evil' }))), true);
        assert.strictEqual(s.lampaEvent(called(JSON.stringify({ type: 'ready' }), null)), true);
        assert.deepStrictEqual(s.events, [{ type: 'controller', name: 'menu' }]);
    });
    it('lampaEvent accepts only the main frame default world of a Lampa page', () => {
        const ready = '{"type":"root-back"}';
        let s = fakeSession();
        assert.strictEqual(s.lampaEvent(called(ready)), true, 'no known context: consumed, dropped');
        s.lampaEvent(context(2, 'F2', 'http://lampa.mx'));                       // same-origin iframe
        s.lampaEvent(context(3, 'F1', 'http://lampa.mx', false));                // isolated world
        s.lampaEvent(context(4, 'F1', 'https://evil.example'));                  // stale context, other origin
        for (const id of [2, 3, 4, 9]) s.lampaEvent(called(ready, 'S1', null, id));
        assert.deepStrictEqual(s.events, []);
        // the tab left Lampa: the main frame context no longer speaks for it
        s = lampaPage(fakeSession());
        s.tabs[0].url = 'https://example.com/';
        s.lampaEvent(context(1, 'F1', 'https://example.com'));
        s.lampaEvent(called(ready));
        assert.deepStrictEqual(s.events, []);
        // mirror on a shared GitHub Pages host: the base path must match
        s = fakeSession();
        s.tabs[0].url = 'https://yumata.github.io/other/';
        s.lampaEvent(context(1, 'F1', 'https://yumata.github.io'));
        s.lampaEvent(called(ready));
        assert.deepStrictEqual(s.events, []);
        s.tabs[0].url = 'https://yumata.github.io/lampa/';
        s.lampaEvent(called(ready));
        assert.deepStrictEqual(s.events, [{ type: 'root-back' }]);
        // cleared contexts are forgotten
        s.lampaEvent({ method: 'Runtime.executionContextsCleared', sessionId: 'S1', params: {} });
        s.lampaEvent(called(ready));
        assert.strictEqual(s.events.length, 1);
        s.lampaEvent(context(5, 'F1', 'https://yumata.github.io'));
        s.lampaEvent({ method: 'Runtime.executionContextDestroyed', sessionId: 'S1', params: { executionContextId: 5 } });
        s.lampaEvent(called(ready, 'S1', null, 5));
        assert.strictEqual(s.events.length, 1);
    });
    it('lampaEvent leaves other events to the rest of BrowserSession.event()', () => {
        const s = fakeSession();
        assert.strictEqual(s.lampaEvent(called('{"type":"ready"}', 'S1', '__mguPermissionUIRequest')), false);
        assert.strictEqual(s.lampaEvent({ method: 'Page.loadEventFired', sessionId: 'S1', params: {} }), false);
        assert.strictEqual(s.lampaEvent(null), false);
        assert.strictEqual(s.lampaEvent({ method: 'Runtime.bindingCalled', sessionId: 'S1' }), false);
        assert.deepStrictEqual(s.events, []);
    });
});

describe('BrowserSession wiring (forked vendored files)', () => {
    it('browser_session merges the mixin and offers events to lampaEvent first', () => {
        const Browser = require('../src/backend/browser_session');
        for (const k of ['installLampa', 'lampaEvent', 'lampaLocale', 'lampaConfigure']) assert.strictEqual(typeof Browser.prototype[k], 'function', k);
        const seen = [];
        const fake = { lampaEvent: e => { seen.push(e.method); return true; }, findEvent() { throw new Error('must not reach findEvent'); } };
        Browser.prototype.event.call(fake, called('{"type":"ready"}'));
        assert.deepStrictEqual(seen, ['Runtime.bindingCalled']);
    });
    it('browser_pages installs the bootstrap after installVideoFit for every tab session', async () => {
        const Pages = require('../src/backend/browser_pages');
        const order = [], pipe = { send: (m) => { order.push(m); return Promise.resolve({}); } };
        const tab = { session: 'T1' };
        const self = {
            pipe: pipe, epoch: 1, tabs: [tab], requireAllowed() {},
            applyLocale: () => { order.push('locale'); return Promise.resolve(); },
            applyPagePerformance: () => { order.push('performance'); return Promise.resolve(); },
            installVideoFit: () => { order.push('videofit'); return Promise.resolve(); },
            installLampa: (session, p) => { order.push('lampa:' + session + ':' + (p === pipe)); return Promise.resolve(); }
        };
        await Pages._initializeTabSession.call(self, tab, pipe, 1);
        assert.deepStrictEqual(order.slice(-2), ['videofit', 'lampa:T1:true']);
    });
});
