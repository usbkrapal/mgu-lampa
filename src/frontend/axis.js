'use strict';
// axis.js - which arrow keys the knob rotation sends in Lampa (ARCHITECTURE §4.2, §4.3).
// Controller names are Lampa's own Controller.add('<name>') ids, reported by the page
// bootstrap ({type:'controller', name}). The table is data, tuned against the live site.

const HORIZONTAL = ['items_line', 'extensions_line', 'radio_line', 'head', 'full_start',
    'player', 'player_panel', 'player_footer', 'player_footer_element', 'player_rewind'];
const SETTINGS = ['auto', 'vertical', 'horizontal'];
const MAX_BURST = 8;
const TILT_KEYS = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' };

function axisFor(controllerName, setting) {
    if (setting === 'vertical' || setting === 'horizontal') return setting;
    return HORIZONTAL.indexOf(String(controllerName || '')) >= 0 ? 'horizontal' : 'vertical';
}

// One rotary event (from rotary.js) -> [{key, kind}] where kind is 'rotate'|'tilt'|'press'.
// Rotation bursts are capped at MAX_BURST presses.
function keysFor(event, axis) {
    if (!event || typeof event !== 'object') return [];
    if (typeof event.rotate === 'number' && event.rotate) {
        const n = Math.min(MAX_BURST, Math.abs(Math.trunc(event.rotate)));
        const forward = event.rotate > 0;
        const key = axis === 'horizontal' ? (forward ? 'ArrowRight' : 'ArrowLeft') : (forward ? 'ArrowDown' : 'ArrowUp');
        const out = [];
        for (let i = 0; i < n; i++) out.push({ key: key, kind: 'rotate' });
        return out;
    }
    if (event.tilt && TILT_KEYS[event.tilt]) return [{ key: TILT_KEYS[event.tilt], kind: 'tilt' }];
    if (event.press === 'short') return [{ key: 'Enter', kind: 'press' }];
    if (event.press === 'long') return [{ key: 'Escape', kind: 'press' }];
    return [];
}

// What a {type:...} 'lampa' event from the backend means for the frontend.
// Returns {mode?, controller?, ready?, player?} (empty object when nothing changes).
function lampaEffect(ev) {
    if (!ev || typeof ev !== 'object') return {};
    switch (ev.type) {
        case 'root-back': return { mode: 'home' };
        case 'controller': return { controller: String(ev.name || '').slice(0, 40) };
        case 'ready': return { ready: true };
        case 'player': return ev.state === 'start' ? { player: true } : ev.state === 'destroy' ? { player: false } : {};
        default: return {};
    }
}

module.exports = axisFor;
module.exports.axisFor = axisFor;
module.exports.keysFor = keysFor;
module.exports.lampaEffect = lampaEffect;
module.exports.HORIZONTAL = HORIZONTAL;
module.exports.SETTINGS = SETTINGS;
module.exports.MAX_BURST = MAX_BURST;
