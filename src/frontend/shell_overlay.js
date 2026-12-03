'use strict';
// Overlays over the Lampa page (mode 'lampa'), driven by status_model.evaluate().overlay:
//   starting, loading                  full cover: wordmark + spinner + line
//   driving                            full opaque cover (the picture must go): icon,
//                                      title, detail, speed, OK
//   service-missing, waiting-app, service-failed, offline, no-https, boot-timeout, fault
//                                      the page dimmed + one centred card with actions
//   offsite (bar:true)                 a bottom bar; the page stays usable above it
//
// draw(cv, T, state, actions)
//   state = { lang, focus, now,
//     status:    status_model.evaluate() result {row, overlay:{kind, title, detail, args, actions:[{id,label}],
//                spinner?, bar?, pause?, reason?}, primary}
//     speed:     km/h number | null (driving overlay; null/unknown -> "speed unknown")
//     driveMode: 'pause' | 'audio' (driving overlay icon) }
//   actions = { act(id) for every overlay action id (close, retry, wifi, check, reload, mirror,
//               mainServer, restart, return, ok), changed() }
//   Each action target has key 'ov-' + id.
// kind(status)      overlay kind or null
// covers(status)    true when the overlay hides the page (input then goes to the overlay)
// focusFor(status)  the target key the controller should be on, or null

const W = require('./shell_widgets');

const COVER = ['starting', 'loading', 'driving'];
const CARD_ICON = { offline: 'wifiOff', 'no-https': 'wifiOff', 'boot-timeout': 'alert', fault: 'alert', 'service-missing': 'alert', 'waiting-app': 'info', 'service-failed': 'alert' };

function ov(status) { return status && status.overlay ? status.overlay : null; }
function kind(status) { const o = ov(status); return o ? o.kind : null; }
function covers(status) { const o = ov(status); return !!o && !o.bar; }
function key(id) { return 'ov-' + id; }
function focusFor(status) {
    const o = ov(status);
    if (!o || !o.actions || !o.actions.length) return null;
    const p = status.primary && o.actions.some((a) => a.id === status.primary) ? status.primary : o.actions[0].id;
    return key(p);
}

function buttons(u, o, primary, right, y, opts) {
    const T = u.T, list = o.actions || [], gap = 16;
    const ws = list.map((a) => Math.max(200, Math.ceil(W.width(u, u.t(a.label), T.size.body, a.id === primary ? 'bold' : 'regular')) + 64));
    let x = right - ws.reduce((s, w) => s + w, 0) - gap * Math.max(0, ws.length - 1);
    if (opts && opts.center) x = opts.center - (right - x) / 2;
    list.forEach((a, i) => {
        W.button(u, { x: x, y: y, w: ws[i], label: u.t(a.label), key: key(a.id), primary: a.id === primary, run: () => u.actions.act && u.actions.act(a.id) });
        x += ws[i] + gap;
    });
}

function splash(u, o, H) {
    const T = u.T, cx = T.W / 2, cy = H / 2;
    u.cv.fillRect(0, 0, T.W, H, T.cover);
    W.text(u, u.t('app.title'), cx, cy - 40, T.size.hero, T.text, { font: 'bold', align: 'center' });
    W.spinner(u, cx, cy + 46, 22);
    W.text(u, W.fit(u, u.t(o.title, o.args), T.size.body, T.W - 2 * T.margin), cx, cy + 116, T.size.body, T.dim, { align: 'center' });
}

function driving(u, o, H) {
    const T = u.T, st = u.state, cx = T.W / 2;
    u.cv.fillRect(0, 0, T.W, H, T.cover);
    const audio = o.pause === false && st.driveMode === 'audio';
    const top = 96;
    u.cv.circle(cx, top + 48, 48, T.accentSoftHi);
    W.icon(u, audio ? 'sound' : 'pause', cx + (audio ? 6 : 0), top + 48, 44, T.accent);
    const title = W.wrap(u, u.t(o.title, o.args), T.size.title, 1100, 2, 'bold');
    let y = top + 148;
    title.forEach((l, i) => W.text(u, l, cx, y + i * 46, T.size.title, T.text, { font: 'bold', align: 'center' }));
    y += (title.length - 1) * 46 + 48;
    if (o.detail) W.text(u, W.fit(u, u.t(o.detail, o.args), T.size.body, 1100), cx, y, T.size.body, T.dim, { align: 'center' });
    // speed: what the gate saw
    const known = typeof st.speed === 'number' && isFinite(st.speed) && o.reason !== 'unknown-speed';
    const sp = known ? u.t('overlay.drive.speed', { speed: Math.round(st.speed) }) : u.t('overlay.drive.unknown');
    W.chip(u, cx + (W.width(u, sp, T.size.caption) + 62) / 2, y + 52, sp, known ? 'warn' : 'dim');
    if ((o.actions || []).length) buttons(u, o, (u.state.status && u.state.status.primary) || o.actions[0].id, 0, Math.min(H - 24 - T.ctlH, y + 52 + 22 + 44), { center: cx });
}

function card(u, o, H) {
    const T = u.T, primary = (u.state.status && u.state.status.primary) || (o.actions && o.actions[0] && o.actions[0].id);
    u.cv.fillRect(0, 0, T.W, H, T.scrim);
    const w = 1000, pad = 56, x = (T.W - w) / 2, iconS = 56;
    const tx = x + pad + iconS + 28, tw = x + w - pad - tx;
    const title = W.wrap(u, u.t(o.title, o.args), T.size.title, tw, 2, 'bold');
    const detail = o.detail ? W.wrap(u, u.t(o.detail, o.args), T.size.body, tw, 3) : [];
    const hasButtons = (o.actions || []).length > 0;
    const h = pad + title.length * 46 + (detail.length ? 16 + detail.length * 34 : 0) + (hasButtons ? 44 + T.ctlH : 0) + pad - 8;
    const y = Math.round((H - h) / 2);
    u.cv.roundRect(x, y, w, h, T.r.card, T.raised);
    const tone = o.kind === 'offline' || o.kind === 'no-https' || o.kind === 'boot-timeout' ? T.warn : T.crit;
    u.cv.circle(x + pad + iconS / 2, y + pad + iconS / 2 - 8, iconS / 2 + 8, T.surface);
    W.icon(u, CARD_ICON[o.kind] || 'alert', x + pad + iconS / 2, y + pad + iconS / 2 - 8, 40, tone);
    let ty = y + pad + 28;
    title.forEach((l, i) => W.text(u, l, tx, ty + i * 46, T.size.title, T.text, { font: 'bold' }));
    ty += (title.length - 1) * 46 + 16;
    detail.forEach((l, i) => W.text(u, l, tx, ty + 34 * (i + 1), T.size.body, T.dim));
    if (hasButtons) buttons(u, o, primary, x + w - pad, y + h - pad - T.ctlH + 8);
}

function bar(u, o, H) {
    const T = u.T, m = T.margin, h = 104, y = H - 24 - h, primary = (u.state.status && u.state.status.primary) || 'return';
    u.cv.roundRect(m, y, T.W - 2 * m, h, T.r.card, T.raised);
    W.icon(u, 'info', m + 56, y + h / 2, 36, T.accent);
    W.text(u, W.fit(u, u.t(o.title, o.args), T.size.body, 700), m + 100, W.mid(y + h / 2, T.size.body), T.size.body, T.text);
    buttons(u, o, primary, T.W - m - 16, y + (h - T.ctlH) / 2);
}

function draw(cv, T, state, actions) {
    const u = W.ui(cv, T, state, actions), o = ov(u.state.status);
    if (!o) return;
    const H = cv.h + (cv.extra || 0);
    if (o.bar) return bar(u, o, H);
    if (o.kind === 'driving') return driving(u, o, H);
    if (COVER.indexOf(o.kind) >= 0 || o.spinner) return splash(u, o, H);
    return card(u, o, H);
}

module.exports = { draw, kind, covers, focusFor, key };
