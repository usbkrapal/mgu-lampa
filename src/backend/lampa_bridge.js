'use strict';
// Validates payloads the page bootstrap sends through the CDP binding
// `mguLampaBridge` (Runtime.bindingCalled). Any script on the page can call
// the binding, so only a fixed set of UI hints passes, normalised to fresh
// objects with known fields. Nothing here grants the page any capability.
const MAX_BYTES = 1024;
const BINDING = 'mguLampaBridge';
// Real Lampa controller ids are lower case with '_' and sometimes '-'
// ('player-loading', 'console-tabs'). Anything else is reported as ''.
const CONTROLLER = /^[a-z0-9_-]{1,40}$/;
const TYPES = ['ready', 'controller', 'root-back', 'boot-timeout', 'player', 'storage-error', 'codec'];

function parse(payload) {
    if (typeof payload !== 'string' || !payload || Buffer.byteLength(payload, 'utf8') > MAX_BYTES) return null;
    let m;
    try { m = JSON.parse(payload); } catch (e) { return null; }
    if (!m || typeof m !== 'object' || Array.isArray(m) || typeof m.type !== 'string') return null;
    switch (m.type) {
        case 'ready': return { type: 'ready' };
        case 'root-back': return { type: 'root-back' };
        case 'storage-error': return { type: 'storage-error' };
        case 'controller': return { type: 'controller', name: typeof m.name === 'string' && CONTROLLER.test(m.name) ? m.name : '' };
        case 'boot-timeout': return { type: 'boot-timeout', noNetwork: m.noNetwork === true };
        case 'player': return m.state === 'start' || m.state === 'destroy' ? { type: 'player', state: m.state } : null;
        // a playing <video> without decoded picture (HEVC) or sound (AC-3/E-AC-3)
        case 'codec': return m.video === true || m.audio === true ? { type: 'codec', video: m.video === true, audio: m.audio === true } : null;
        default: return null;
    }
}

module.exports = { parse: parse, BINDING: BINDING, MAX_BYTES: MAX_BYTES, TYPES: TYPES, CONTROLLER: CONTROLLER };
