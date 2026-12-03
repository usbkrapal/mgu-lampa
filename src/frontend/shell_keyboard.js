'use strict';
// On-screen keyboard: a digit row, four rows of the layout (ru ЙЦУКЕН, en,
// de, symbols; lampa_locale.keyboardRows) and a bottom row with layout switch,
// shift, space and backspace. Keys are at least 72 px on the short side.
//
//   create({layouts, layout}) -> kb {layouts, layout, shift}
//       layouts: cycle order, default ['en', 'ru', 'sym']
//   draw(cv, T, state, actions)
//       state   = {lang, focus, now, kb, rect:{x, y, w, h}, upperOnly?}
//       actions = {type(ch), backspace(), changed()}
//   drawIn(u, kb, rect, actions)   same, inside another screen's ui context
//   keyCount(kb)                   number of targets drawn
// Target keys: 'kb-<row>-<i>' for characters, 'kb-layout', 'kb-shift', 'kb-space',
// 'kb-back'. The keyboard mutates kb (layout, shift) itself and calls changed().

const W = require('./shell_widgets');
const L = require('./lampa_locale');

const GAP = 8;

function create(opts) {
    const o = opts || {};
    const layouts = Array.isArray(o.layouts) && o.layouts.length ? o.layouts.filter((l) => L.LAYOUTS.indexOf(l) >= 0) : ['en', 'ru', 'sym'];
    return { layouts: layouts, layout: layouts.indexOf(o.layout) >= 0 ? o.layout : layouts[0], shift: false };
}

function rows(kb) { return [L.DIGITS].concat(L.keyboardRows(kb.layout)); }

function upper(ch) { return ch === 'ß' ? 'ẞ' : ch.toUpperCase(); }

function keyCount(kb) { return rows(kb).reduce((n, r) => n + Array.from(r).length, 0) + 4; }

function key(u, x, y, w, h, label, keyName, run, opts) {
    const T = u.T, o = opts || {}, focus = u.focus === keyName;
    const fill = o.on ? (focus ? T.accentHi : T.accent) : focus ? T.surfaceHi : o.soft ? '#ffffff09' : T.surface;
    u.cv.roundRect(x, y, w, h, T.r.key, fill);
    const color = o.on ? T.accentInk : o.enabled === false ? T.off : T.text, cy = y + h / 2;
    if (o.icon) W.icon(u, o.icon, x + w / 2, cy, 34, color, o.iconOpts);
    else {
        const size = o.size || T.size.key;
        W.text(u, W.fit(u, label, size, w - 16), x + w / 2, W.mid(cy, size) + (o.lift || 0), size, color, { align: 'center', font: o.font });
    }
    if (o.enabled !== false) W.target(u, x, y, w, h, run, keyName);
}

function drawIn(u, kb, rect, actions) {
    const T = u.T, a = actions || {}, rs = rows(kb), n = rs.length + 1;
    const rh = Math.floor((rect.h - (n - 1) * GAP) / n), kw = (rect.w - 9 * GAP) / 10;
    const letters = kb.layout !== 'sym';
    rs.forEach((row, r) => {
        const chars = Array.from(row), rowW = chars.length * kw + (chars.length - 1) * GAP;
        const x0 = rect.x + (rect.w - rowW) / 2, y = rect.y + r * (rh + GAP);
        chars.forEach((ch, i) => {
            const v = letters && kb.shift ? upper(ch) : ch;
            // lowercase letters sit low in the em box: lift them a little so rows look even
            key(u, x0 + i * (kw + GAP), y, kw, rh, v, 'kb-' + r + '-' + i, () => a.type && a.type(v), { lift: /[a-zа-яёäöüß]/.test(v) ? -2 : 0 });
        });
    });
    const y = rect.y + (n - 1) * (rh + GAP);
    const lw = Math.round(kw * 1.5 + GAP / 2), sw = lw, bw = Math.round(kw * 2 + GAP), spaceW = rect.w - lw - sw - bw - 3 * GAP;
    const next = kb.layouts[(kb.layouts.indexOf(kb.layout) + 1) % kb.layouts.length];
    let x = rect.x;
    key(u, x, y, lw, rh, u.t('kb.layout.' + next), 'kb-layout', () => { kb.layout = next; kb.shift = false; }, { size: T.size.body, font: 'bold', soft: true, enabled: kb.layouts.length > 1 });
    x += lw + GAP;
    key(u, x, y, sw, rh, '', 'kb-shift', () => { kb.shift = !kb.shift; }, { icon: 'shift', iconOpts: { on: kb.shift }, on: kb.shift && letters, soft: true, enabled: letters });
    x += sw + GAP;
    key(u, x, y, spaceW, rh, u.t('kb.space'), 'kb-space', () => a.type && a.type(' '), { size: T.size.body, soft: true });
    x += spaceW + GAP;
    key(u, x, y, bw, rh, '', 'kb-back', () => a.backspace && a.backspace(), { icon: 'backspace', soft: true });
}

function draw(cv, T, state, actions) {
    const u = W.ui(cv, T, state, actions), st = u.state;
    const kb = st.kb || create();
    drawIn(u, kb, st.rect || { x: 576, y: 24, w: T.W - T.margin - 576, h: cv.h + (cv.extra || 0) - 48 }, u.actions);
}

module.exports = { create, draw, drawIn, rows, keyCount };
