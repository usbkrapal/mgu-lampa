'use strict';
// Shell widgets drawn on the kit Recorder (ctx.canvas(): fillRect, roundRect,
// strokeRoundRect, arc, line, quad, text, textWidth, target). Pure drawing:
// no kit require, so tests can pass any object with those methods.
//
//   const u = ui(cv, T, state, actions)   per-frame context:
//       u.cv u.T u.lang u.focus (target key the controller is on, without 'tgt:')
//       u.now (ms; state.now or Date.now()) u.t(key, args) u.changed()
//   text(u, str, x, y, size, color, {font:'regular'|'bold'|'light', align})
//       always literal (no kit i18n); returns the drawn width
//   fit(u, str, size, width, font) -> str        single line, '…' when cut
//   wrap(u, str, size, width, maxLines, font) -> [lines]
//   surface(u, x, y, w, h, {r, fill, focus})
//   button(u, {x, y, w, h, label, key, run, primary, enabled, tone, icon, align})
//   header(u, title, onBack, {key})          back square + screen title
//   chip(u, right, cy, label, tone) -> width  status pill (dot + text), not a target
//   bars(u, x, bottom, level, {h, w, gap, color, off})   shape-drawn signal bars
//   dots(u, right, cy, count, index)        option position dots
//   icon(u, name, cx, cy, size, color, opts)
//   spinner(u, cx, cy, r, color)
//   dialog(u, {title, body, buttons:[{label, key, run, primary, tone}], tone})
//   target(u, x, y, w, h, run, key)        registers unless u.inert (page under a dialog)
//
// Every target: cv.target(x, y, w, h, run, key). Keys are stable strings, the
// display rings the one the controller is on (browser_layout.js). The focused
// element is also lifted (surfaceHi) so the ring is never the only cue.

const L = require('./lampa_locale');

const FONTS = { regular: 'label', bold: 'bold', light: 'light', label: 'label' };

function ui(cv, T, state, actions) {
    state = state || {};
    actions = actions || {};
    const lang = L.TABLES[state.lang] ? state.lang : L.language(state.lang);
    return {
        cv: cv, T: T, state: state, actions: actions, lang: lang,
        focus: state.focus ? String(state.focus).replace(/^tgt:/, '') : '',
        now: typeof state.now === 'number' ? state.now : Date.now(),
        t: (key, args) => L.t(key, lang, args),
        changed: () => { if (typeof actions.changed === 'function') actions.changed(); }
    };
}

// The baked atlases carry « » – — … · but not typographic double quotes.
function clean(s) {
    return String(s == null ? '' : s).replace(/[“”„‟″]/g, '"').replace(/[‘’‚‛]/g, '\'')
        .replace(/[\u0000-\u001f\u007f]+/g, ' ');
}

function font(f) { return FONTS[f] || 'label'; }

// The 64 px bold/light atlases hold Latin only: past 36 logical px (44 device px
// at 1.2x) text with other scripts is set at 36 so it never turns into '?'.
function safeSize(s, size) { return size > 36 && /[^\u0000-\u024f\u2000-\u206f]/.test(s) ? 36 : size; }

function text(u, str, x, y, size, color, opts) {
    const o = opts || {}, s = clean(str);
    return u.cv.text(s, x, y, safeSize(s, size), color, { literal: true, font: font(o.font), align: o.align });
}

function width(u, str, size, f) { const s = clean(str); return u.cv.textWidth(s, safeSize(s, size), { literal: true, font: font(f) }); }

function fit(u, str, size, w, f) {
    const s = clean(str);
    if (width(u, s, size, f) <= w) return s;
    const chars = Array.from(s);
    while (chars.length > 1 && width(u, chars.join('').replace(/\s+$/, '') + '…', size, f) > w) chars.pop();
    return chars.join('').replace(/\s+$/, '') + '…';
}

function wrap(u, str, size, w, maxLines, f) {
    const max = maxLines > 0 ? maxLines : 99;
    const words = clean(str).split(/\s+/).filter(Boolean), lines = [];
    let line = '';
    const push = (s) => { lines.push(s); };
    for (let i = 0; i < words.length; i++) {
        let word = words[i];
        const tryLine = line ? line + ' ' + word : word;
        if (width(u, tryLine, size, f) <= w) { line = tryLine; continue; }
        if (line) { push(line); line = ''; }
        // a word wider than the line: split by characters
        while (width(u, word, size, f) > w) {
            const chars = Array.from(word);
            let n = chars.length;
            while (n > 1 && width(u, chars.slice(0, n).join(''), size, f) > w) n--;
            push(chars.slice(0, n).join(''));
            word = chars.slice(n).join('');
        }
        line = word;
    }
    if (line) push(line);
    if (lines.length > max) {
        const kept = lines.slice(0, max);
        kept[max - 1] = fit(u, kept[max - 1] + ' ' + lines.slice(max).join(' '), size, w, f);
        if (!/…$/.test(kept[max - 1])) kept[max - 1] = fit(u, kept[max - 1] + '…', size, w, f);
        return kept;
    }
    return lines;
}

function surface(u, x, y, w, h, opts) {
    const o = opts || {}, T = u.T;
    u.cv.roundRect(x, y, w, h, o.r == null ? T.r.card : o.r, o.fill || (o.focus ? T.surfaceHi : T.surface));
}

function toneColor(T, tone) {
    return tone === 'ok' ? T.ok : tone === 'warn' ? T.warn : tone === 'crit' ? T.crit : tone === 'accent' ? T.accent : tone === 'dim' ? T.faint : T.text;
}

// u.inert (set while a dialog covers the page) draws without registering targets.
function target(u, x, y, w, h, run, key) {
    if (u.inert) return;
    u.cv.target(x, y, w, h, () => { const r = run && run(); u.changed(); return r; }, key);
}

// Centre a single text line of `size` in a box: baseline offset from the box centre.
function mid(cy, size) { return Math.round(cy + size * 0.36); }

function button(u, b) {
    const T = u.T, enabled = b.enabled !== false, focus = enabled && u.focus === b.key;
    const h = b.h || T.ctlH, r = b.r == null ? T.r.control : b.r, size = b.size || T.size.body;
    let fill = focus ? T.surfaceHi : T.surface, color = enabled ? toneColor(T, b.tone) : T.off, f = 'regular';
    if (b.primary && enabled) { fill = focus ? T.accentHi : T.accent; color = T.accentInk; f = 'bold'; }
    if (!enabled) fill = '#ffffff08';
    u.cv.roundRect(b.x, b.y, b.w, h, r, fill);
    const iconW = b.icon ? Math.round(size * 1.1) : 0, gap = b.icon && b.label ? 14 : 0;
    const avail = b.w - 48 - iconW - gap;
    const label = b.label ? fit(u, b.label, size, avail, f) : '';
    const tw = label ? width(u, label, size, f) : 0, total = iconW + gap + tw;
    let x0 = b.align === 'left' ? b.x + 28 : b.x + (b.w - total) / 2;
    const cy = b.y + h / 2;
    if (b.icon) { icon(u, b.icon, x0 + iconW / 2, cy, iconW, color, b.iconOpts); x0 += iconW + gap; }
    if (label) text(u, label, x0, mid(cy, size), size, color, { font: f });
    if (enabled && b.run) target(u, b.x, b.y, b.w, h, b.run, b.key);
    return b.w;
}

function header(u, title, onBack, opts) {
    const T = u.T, key = (opts && opts.key) || 'back', x = 40, y = 20, s = T.ctlH;
    const focus = u.focus === key;
    u.cv.roundRect(x, y, s, s, T.r.control, focus ? T.surfaceHi : T.surface);
    icon(u, 'back', x + s / 2, y + s / 2, 30, T.text);
    target(u, x, y, s, s, onBack, key);
    const tx = x + s + 28, maxW = (opts && opts.maxW) || 760;
    text(u, fit(u, title, T.size.title, maxW, 'bold'), tx, mid(y + s / 2, T.size.title), T.size.title, T.text, { font: 'bold' });
}

function chip(u, right, cy, label, tone) {
    const T = u.T, size = T.size.caption, h = 44, padX = 20, dot = 10;
    const s = fit(u, label, size, 560, 'regular');
    const w = padX + dot + 12 + width(u, s, size) + padX, x = right - w;
    u.cv.roundRect(x, cy - h / 2, w, h, h / 2, T.surface);
    u.cv.circle(x + padX + dot / 2, cy, dot / 2, toneColor(T, tone || 'dim'));
    text(u, s, x + padX + dot + 12, mid(cy, size), size, T.text);
    return w;
}

// Four bars rising left to right; `level` 0..4 bars lit.
function bars(u, x, bottom, level, opts) {
    const o = opts || {}, T = u.T, h = o.h || 28, w = o.w || 6, gap = o.gap == null ? 4 : o.gap;
    for (let i = 0; i < 4; i++) {
        const bh = Math.round(h * (i + 1) / 4);
        u.cv.roundRect(x + i * (w + gap), bottom - bh, w, bh, Math.min(w / 2, 3), i < level ? (o.color || T.text) : (o.off || '#ffffff24'));
    }
    return 4 * w + 3 * gap;
}

function dots(u, right, cy, count, index) {
    const T = u.T, r = 4, gap = 10;
    for (let i = 0; i < count; i++) {
        const cx = right - (count - 1 - i) * (2 * r + gap) - r;
        u.cv.circle(cx, cy, r, i === index ? T.accent : '#ffffff2e');
    }
}

// Round-jointed polyline.
function stroke(u, pts, w, c) {
    for (let i = 1; i < pts.length; i++) u.cv.line(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], w, c);
    for (let i = 0; i < pts.length; i++) u.cv.circle(pts[i][0], pts[i][1], w / 2, c);
}

function icon(u, name, cx, cy, s, c, opts) {
    const cv = u.cv, k = s / 2, sw = Math.max(3, Math.round(s / 9));
    switch (name) {
    case 'back': stroke(u, [[cx + k * 0.3, cy - k * 0.6], [cx - k * 0.3, cy], [cx + k * 0.3, cy + k * 0.6]], sw, c); break;
    case 'prev': stroke(u, [[cx + k * 0.25, cy - k * 0.5], [cx - k * 0.25, cy], [cx + k * 0.25, cy + k * 0.5]], sw, c); break;
    case 'next': stroke(u, [[cx - k * 0.25, cy - k * 0.5], [cx + k * 0.25, cy], [cx - k * 0.25, cy + k * 0.5]], sw, c); break;
    case 'play': cv.quad([[cx - k * 0.42, cy - k * 0.62], [cx + k * 0.62, cy], [cx + k * 0.62, cy + 0.01], [cx - k * 0.42, cy + k * 0.62]], c); break;
    case 'pause': cv.roundRect(cx - k * 0.55, cy - k * 0.7, k * 0.38, k * 1.4, k * 0.12, c); cv.roundRect(cx + k * 0.17, cy - k * 0.7, k * 0.38, k * 1.4, k * 0.12, c); break;
    case 'close': stroke(u, [[cx - k * 0.42, cy - k * 0.42], [cx + k * 0.42, cy + k * 0.42]], sw, c); stroke(u, [[cx + k * 0.42, cy - k * 0.42], [cx - k * 0.42, cy + k * 0.42]], sw, c); break;
    case 'check': stroke(u, [[cx - k * 0.55, cy + k * 0.02], [cx - k * 0.15, cy + k * 0.42], [cx + k * 0.6, cy - k * 0.42]], sw, c); break;
    case 'sliders': {
        const knob = [0.35, -0.3, 0.1];
        for (let i = 0; i < 3; i++) {
            const y = cy + (i - 1) * k * 0.62;
            cv.roundRect(cx - k * 0.85, y - sw / 2, k * 1.7, sw, sw / 2, c);
            cv.circle(cx + k * knob[i] * 1.6, y, sw * 1.45, c);
        }
        break;
    }
    case 'lock': {
        const bw = k * 1.1, bh = k * 0.85, by = cy - k * 0.1;
        cv.roundRect(cx - bw / 2, by, bw, bh, k * 0.16, c);
        const rr = k * 0.34, sy = by;
        cv.arc(cx, sy - k * 0.14, rr - sw / 2, rr + sw / 2, -90, 90, c);
        cv.fillRect(cx - rr - sw / 2, sy - k * 0.14, sw, k * 0.16, c);
        cv.fillRect(cx + rr - sw / 2, sy - k * 0.14, sw, k * 0.16, c);
        break;
    }
    case 'refresh': {
        const r = k * 0.62;
        cv.arc(cx, cy, r - sw / 2, r + sw / 2, 40, 320, c, { round: true });
        // arrow head at the 40 degree end, pointing clockwise
        const a = 40 * Math.PI / 180, ex = cx + Math.sin(a) * r, ey = cy - Math.cos(a) * r, hs = k * 0.42;
        cv.quad([[ex - hs * 0.55, ey - hs * 0.55], [ex + hs * 0.75, ey - hs * 0.15], [ex + hs * 0.75, ey - hs * 0.14], [ex + hs * 0.05, ey + hs * 0.8]], c);
        break;
    }
    case 'backspace': {
        const l = cx - k * 0.95, m = cx - k * 0.45, r = cx + k * 0.9, tp = cy - k * 0.58, bt = cy + k * 0.58;
        stroke(u, [[l, cy], [m, tp], [r, tp], [r, bt], [m, bt], [l, cy]], sw, c);
        const xc = cx + k * 0.22, xs = k * 0.26;
        stroke(u, [[xc - xs, cy - xs], [xc + xs, cy + xs]], sw, c);
        stroke(u, [[xc + xs, cy - xs], [xc - xs, cy + xs]], sw, c);
        break;
    }
    case 'shift': {
        const on = opts && opts.on, tp = cy - k * 0.8, mid = cy, bt = cy + k * 0.62, hw = k * 0.78, sw2 = k * 0.36;
        if (on) {
            cv.quad([[cx, tp], [cx + hw, mid], [cx - hw, mid], [cx, tp]], c);
            cv.quad([[cx - hw, mid], [cx + hw, mid], [cx + hw - 0.01, mid], [cx - hw, mid + 0.01]], c);
            cv.fillRect(cx - sw2, mid - 1, sw2 * 2, bt - mid + 1, c);
        } else stroke(u, [[cx, tp], [cx + hw, mid], [cx + sw2, mid], [cx + sw2, bt], [cx - sw2, bt], [cx - sw2, mid], [cx - hw, mid], [cx, tp]], sw, c);
        break;
    }
    case 'sound': {
        cv.roundRect(cx - k * 0.9, cy - k * 0.3, k * 0.42, k * 0.6, k * 0.08, c);
        cv.quad([[cx - k * 0.55, cy - k * 0.3], [cx - k * 0.05, cy - k * 0.72], [cx - k * 0.05, cy + k * 0.72], [cx - k * 0.55, cy + k * 0.3]], c);
        cv.arc(cx - k * 0.05, cy, k * 0.4 - sw / 2, k * 0.4 + sw / 2, 45, 135, c, { round: true });
        cv.arc(cx - k * 0.05, cy, k * 0.8 - sw / 2, k * 0.8 + sw / 2, 45, 135, c, { round: true });
        break;
    }
    case 'alert': {
        const r = k * 0.9;
        cv.arc(cx, cy, r - sw / 2, r + sw / 2, 0, 360, c);
        cv.roundRect(cx - sw / 2, cy - k * 0.5, sw, k * 0.62, sw / 2, c);
        cv.circle(cx, cy + k * 0.42, sw * 0.65, c);
        break;
    }
    case 'info': {
        const r = k * 0.9;
        cv.arc(cx, cy, r - sw / 2, r + sw / 2, 0, 360, c);
        cv.roundRect(cx - sw / 2, cy - k * 0.12, sw, k * 0.6, sw / 2, c);
        cv.circle(cx, cy - k * 0.42, sw * 0.65, c);
        break;
    }
    case 'wifi': bars(u, cx - k * 0.85, cy + k * 0.7, opts && opts.level != null ? opts.level : 4, { h: k * 1.4, w: Math.max(4, k * 0.32), gap: k * 0.18, color: c, off: opts && opts.off }); break;
    case 'wifiOff': {
        bars(u, cx - k * 0.85, cy + k * 0.7, 0, { h: k * 1.4, w: Math.max(4, k * 0.32), gap: k * 0.18, off: opts && opts.off || '#ffffff38' });
        stroke(u, [[cx - k * 0.95, cy - k * 0.85], [cx + k * 0.95, cy + k * 0.85]], sw, c);
        break;
    }
    default: break;
    }
}

function spinner(u, cx, cy, r, color) {
    const T = u.T, a = (u.now / 4) % 360, sw = Math.max(4, r / 6);
    u.cv.arc(cx, cy, r - sw / 2, r + sw / 2, 0, 360, T.line);
    u.cv.arc(cx, cy, r - sw / 2, r + sw / 2, a, a + 100, color || T.accent, { round: true });
}

// Modal dialog: scrim over everything, one centred card. The first button is
// where the controller starts (the caller sets the focus to its key).
function dialog(u, d) {
    const T = u.T, W = T.W, H = u.cv.h + (u.cv.extra || 0);
    u.cv.fillRect(0, 0, W, H, T.scrim);
    const w = 920, pad = 56, x = (W - w) / 2;
    const bodyLines = d.body ? wrap(u, d.body, T.size.body, w - 2 * pad, 4) : [];
    // d.spinner: a busy dialog without buttons; the spinner sits right of the title
    const titleLines = wrap(u, d.title, T.size.title, w - 2 * pad - (d.spinner ? 72 : 0), 2, 'bold');
    const buttons = d.buttons || [];
    const h = pad + titleLines.length * 46 + (bodyLines.length ? 18 + bodyLines.length * 34 : 0) + (buttons.length ? 40 + T.ctlH : 0) + pad - 10;
    const y = Math.round((H - h) / 2);
    u.cv.roundRect(x, y, w, h, T.r.card, T.raised);
    let ty = y + pad + 30;
    if (d.tone) { u.cv.circle(x + pad + 7, ty - 13, 7, toneColor(T, d.tone)); }
    titleLines.forEach((line, i) => text(u, line, x + pad + (d.tone ? 30 : 0), ty + i * 46, T.size.title, T.text, { font: 'bold' }));
    if (d.spinner) spinner(u, x + w - pad - 24, ty - 13, 24);
    ty += (titleLines.length - 1) * 46 + 18;
    bodyLines.forEach((line, i) => text(u, line, x + pad, ty + 34 * (i + 1), T.size.body, T.dim));
    const by = y + h - pad - T.ctlH + 10;
    const ws = buttons.map((b) => Math.max(200, Math.ceil(width(u, b.label, T.size.body, b.primary ? 'bold' : 'regular')) + 64));
    let bx = x + w - pad - ws.reduce((a, b) => a + b, 0) - 16 * Math.max(0, ws.length - 1);
    buttons.forEach((b, i) => {          // left to right: the controller's order
        button(u, Object.assign({ x: bx, y: by, w: ws[i], h: T.ctlH }, b));
        bx += ws[i] + 16;
    });
    return { x: x, y: y, w: w, h: h };
}

module.exports = { ui, clean, text, width, fit, wrap, surface, button, header, chip, bars, dots, stroke, icon, spinner, dialog, toneColor, target, mid };
