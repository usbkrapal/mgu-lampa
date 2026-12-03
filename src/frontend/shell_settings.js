'use strict';
// Settings and About.
//
// Settings rows (press cycles the value; the store is written by actions.set):
//   startMode  'menu' | 'lampa'                     При запуске
//   server     main URL | mirror URL                Сервер (lampa.mx / зеркало GitHub)
//   zoom       100 | 125                            Масштаб
//   axis       'auto' | 'vertical' | 'horizontal'   Поворот контроллера
//   driveMode  'pause' | 'audio' | 'allow'          Видео в движении (+ description)
//              choosing 'allow' the first time (store.allowWarned false) opens a
//              warning dialog; confirming sets allowWarned and then driveMode
//   Сбросить данные Lampa                           confirm twice -> actions.resetLampa()
//   О приложении                                    view.page = 'about'
//
//   create() -> view {page:'main'|'about', dialog:null|'allow'|'reset1'|'reset2'|'reset', reset:null|'busy'|'done'|'failed', resetError}
//   draw(cv, T, state, actions)
//     state = { lang, focus, now,
//       view:    the object from create() (the screen edits it),
//       store:   {startMode, axis, zoom, server, driveMode, allowWarned}  (lampa_store.js)
//       servers: {main, mirror}  (identity.json home / mirror; defaults below)
//       about:   { versions: {app, runtime, engine, chromium, kit}, experimental: true,
//                  audio:   {text | key, args, tone},     e.g. {text:'CarLifeMedia connected', tone:'ok'}
//                  uplink:  {text | key, args, tone},
//                  service: {text | key, args, tone},
//                  lampa:   {text | key, args, tone},
//                  diag:    [[label, value], ...]  (literal, or 'diag.*' locale keys; as many as fit) } }
//     actions = { back(), set(key, value), resetLampa() -> Promise, audioTest()?, focus(key)?, changed() }
//   back(view) -> true when it handled a long press inside the screen (dialog / about)
//   focusFor(view) -> the key the controller should be on after view changes
// Targets: back, set-startMode, set-server, set-zoom, set-axis, set-driveMode, set-reset,
// set-about; About: back, about-audio; dialogs: dlg-cancel, dlg-ok.

const W = require('./shell_widgets');

const SERVERS = { main: 'http://lampa.mx/', mirror: 'https://yumata.github.io/lampa/' };
const KEYS = { back: 'back', reset: 'set-reset', about: 'set-about', audio: 'about-audio', cancel: 'dlg-cancel', ok: 'dlg-ok' };
const initialFocus = 'set-startMode';

function create() { return { page: 'main', dialog: null, reset: null, resetError: '' }; }

function servers(st) { return Object.assign({}, SERVERS, st.servers || {}); }

function rowsFor(st) {
    const sv = servers(st);
    return [
        { id: 'startMode', label: 'settings.start', values: ['menu', 'lampa'], name: (v) => 'settings.start.' + v },
        { id: 'server', label: 'settings.server', values: [sv.main, sv.mirror], name: (v) => (v === sv.mirror ? 'settings.server.mirror' : 'settings.server.main') },
        { id: 'zoom', label: 'settings.zoom', values: [100, 125], literal: (v) => v + ' %' },
        { id: 'axis', label: 'settings.axis', values: ['auto', 'vertical', 'horizontal'], name: (v) => 'settings.axis.' + v },
        { id: 'driveMode', label: 'settings.drive', values: ['pause', 'audio', 'allow'], name: (v) => 'settings.drive.' + v }
    ];
}

function current(row, store) {
    const v = store[row.id], i = row.values.indexOf(v);
    return i >= 0 ? i : 0;
}

function focusFor(view) {
    if (view && view.dialog) return view.dialog === 'reset' ? KEYS.ok : KEYS.cancel;
    return view && view.page === 'about' ? KEYS.back : initialFocus;
}

function open(u, view, dialog) {
    view.dialog = dialog;
    if (u.actions.focus) u.actions.focus(focusFor(view));
}

function back(view) {
    if (!view) return false;
    if (view.dialog) { if (view.reset !== 'busy') { view.dialog = null; view.reset = null; } return true; }
    if (view.page === 'about') { view.page = 'main'; return true; }
    return false;
}

function cycle(u, view, row) {
    const st = u.state, store = st.store || {}, a = u.actions;
    const next = row.values[(current(row, store) + 1) % row.values.length];
    if (row.id === 'driveMode' && next === 'allow' && !store.allowWarned) { open(u, view, 'allow'); return; }
    if (a.set) a.set(row.id, next);
}

function settingRow(u, view, x, y, w, h, row) {
    const T = u.T, store = u.state.store || {}, key = 'set-' + row.id, focus = u.focus === key;
    W.surface(u, x, y, w, h, { focus: focus });
    const i = current(row, store), v = row.values[i], cy = y + Math.min(h, 92) / 2;
    const value = row.literal ? row.literal(v) : u.t(row.name(v));
    W.dots(u, x + w - 32, cy, row.values.length, i);
    const dotsW = 3 * 18 + 20;          // widest set: values line up in every row
    const vw = Math.min(W.width(u, value, T.size.body, 'bold'), w * 0.5);
    const vx = x + w - 32 - dotsW - vw;
    W.text(u, W.fit(u, value, T.size.body, vw + 1, 'bold'), vx, W.mid(cy, T.size.body), T.size.body, T.accent, { font: 'bold' });
    W.text(u, W.fit(u, u.t(row.label), T.size.body, vx - x - 32 - 24), x + 32, W.mid(cy, T.size.body), T.size.body, T.text);
    W.target(u, x, y, w, h, () => cycle(u, view, row), key);
    return v;
}

function linkRow(u, x, y, w, h, key, label, sub, run, tone) {
    const T = u.T, focus = u.focus === key;
    W.surface(u, x, y, w, h, { focus: focus });
    W.text(u, W.fit(u, label, T.size.body, w - 120), x + 32, y + 40, T.size.body, tone ? W.toneColor(T, tone) : T.text);
    W.text(u, W.fit(u, sub, T.size.caption, w - 120), x + 32, y + 70, T.size.caption, T.faint);
    W.icon(u, 'next', x + w - 44, y + h / 2, 28, T.dim);
    W.target(u, x, y, w, h, run, key);
}

function mainPage(u, view) {
    const T = u.T, st = u.state, store = st.store || {}, m = T.margin, H = u.cv.h + (u.cv.extra || 0);
    W.header(u, u.t('settings.title'), u.actions.back);
    const rows = rowsFor(st), y0 = T.top + 8, rh = 92, gap = 16;
    const leftW = 736, rx = m + leftW + T.gutter, rw = T.W - m - rx;
    rows.slice(0, 4).forEach((row, i) => settingRow(u, view, m, y0 + i * (rh + gap), leftW, rh, row));
    // video while driving: the row plus what the current value does
    const total = 4 * rh + 3 * gap, dh = total - 2 * rh - 2 * gap;
    const dv = settingRow(u, view, rx, y0, rw, dh, rows[4]);
    const desc = W.wrap(u, u.t('settings.drive.' + (['pause', 'audio', 'allow'].indexOf(dv) >= 0 ? dv : 'pause') + '.desc'), T.size.caption, rw - 64, 3);
    // value at the top, what it does on the bottom edge (like the Home cards)
    const dy0 = y0 + dh - 28 - (desc.length - 1) * 30;
    desc.forEach((line, i) => W.text(u, line, rx + 32, dy0 + i * 30, T.size.caption, dv === 'allow' ? T.warn : T.dim));
    linkRow(u, rx, y0 + dh + gap, rw, rh, KEYS.reset, u.t('settings.reset'), u.t('settings.reset.sub'), () => open(u, view, 'reset1'));
    linkRow(u, rx, y0 + dh + gap + rh + gap, rw, rh, KEYS.about, u.t('settings.about'), u.t('settings.about.sub'), () => { view.page = 'about'; if (u.actions.focus) u.actions.focus(KEYS.back); });
    void H; void store;
}

function line(u, spec) {
    if (!spec) return { text: u.t('common.unknown'), tone: null };
    if (typeof spec === 'string') return { text: spec, tone: null };
    return { text: spec.key ? u.t(spec.key, spec.args) : String(spec.text == null ? u.t('common.unknown') : spec.text), tone: spec.tone || null };
}

function kv(u, x, y, w, label, value, tone, badge) {
    const T = u.T;
    const lw = W.text(u, W.fit(u, label, T.size.body, w * 0.5), x, y, T.size.body, T.dim);
    let right = x + w;
    if (tone) { u.cv.circle(right - 6, y - 8, 6, W.toneColor(T, tone)); right -= 24; }
    const maxV = right - (x + lw + 24) - (badge ? 0 : 0);
    const v = W.fit(u, value, T.size.body, maxV);
    W.text(u, v, right, y, T.size.body, T.text, { align: 'right' });
    if (badge) {
        const vw = W.width(u, v, T.size.body), bs = T.size.caption, bw = W.width(u, badge, bs) + 28, bx = right - vw - 16 - bw;
        if (bx > x + lw + 16) { u.cv.roundRect(bx, y - 27, bw, 36, 18, T.warnSoft); W.text(u, badge, bx + 14, y - 2, bs, T.warn); }
    }
}

function aboutPage(u, view) {
    const T = u.T, st = u.state, ab = st.about || {}, vs = ab.versions || {}, m = T.margin, H = u.cv.h + (u.cv.extra || 0);
    W.header(u, u.t('about.title'), () => { view.page = 'main'; if (u.actions.focus) u.actions.focus(KEYS.about); });
    const unknown = u.t('common.unknown'), lw = 736, rx = m + lw + T.gutter, rw = T.W - m - rx, pad = 36;
    const top = T.top;
    // versions (the kit row only when the package knows its kit version); 36 px under the
    // last baseline, the same as the side padding
    const vrows = [['about.app', vs.app, ab.experimental !== false ? u.t('about.experimental') : ''], ['about.runtime', vs.runtime], ['about.engine', vs.engine], ['about.chromium', vs.chromium]];
    if (vs.kit) vrows.push(['about.kit', vs.kit]);
    const vh = 96 + (vrows.length - 1) * 36 + 36;
    W.surface(u, m, top, lw, vh);
    W.text(u, u.t('about.versions'), m + pad, top + 52, T.size.body, T.text, { font: 'bold' });
    vrows.forEach((r, i) => kv(u, m + pad, top + 96 + i * 36, lw - 2 * pad, u.t(r[0]), r[1] ? String(r[1]) : unknown, null, r[2]));
    // diagnostics
    const dy = top + vh + 16, dh = H - 24 - dy;
    W.surface(u, m, dy, lw, dh);
    W.text(u, u.t('about.diag'), m + pad, dy + 48, T.size.body, T.text, { font: 'bold' });
    const diag = Array.isArray(ab.diag) && ab.diag.length ? ab.diag : [[unknown, '']];
    diag.slice(0, Math.max(0, Math.floor((dh - 84 - 36) / 28) + 1)).forEach((d, i) => {
        // a label or value may be a locale key ('diag.lastError'); anything else is literal
        const tr = (x) => { const k = String(x == null ? '' : x); return /^diag\./.test(k) ? u.t(k) : k; };
        const label = tr(d[0]), value = tr(d[1]);
        const yy = dy + 84 + i * 28, lab = W.fit(u, label, T.size.caption, 210);
        W.text(u, lab, m + pad, yy, T.size.caption, T.faint);
        W.text(u, W.fit(u, value, T.size.caption, lw - 2 * pad - 226), m + pad + 226, yy, T.size.caption, T.dim);
    });
    // status
    const sh = H - 24 - top - (ab.audio !== undefined || u.actions.audioTest ? T.ctlH + T.gutter : 0);
    W.surface(u, rx, top, rw, sh);
    W.text(u, u.t('about.status'), rx + pad, top + 52, T.size.body, T.text, { font: 'bold' });
    // stacked: label above value, so long runtime texts keep the full width
    [['about.audio', ab.audio], ['about.uplink', ab.uplink], ['about.service', ab.service], ['about.lampa', ab.lampa]].forEach((r, i) => {
        const l = line(u, r[1]), yy = top + 94 + i * 74;
        W.text(u, W.fit(u, u.t(r[0]), T.size.caption, rw - 2 * pad), rx + pad, yy, T.size.caption, T.faint);
        u.cv.circle(rx + pad + 6, yy + 23, 6, W.toneColor(T, l.tone || 'dim'));
        W.text(u, W.fit(u, l.text, T.size.body, rw - 2 * pad - 24), rx + pad + 24, yy + 31, T.size.body, T.text);
    });
    if (u.actions.audioTest) W.button(u, { x: rx, y: H - 24 - T.ctlH, w: rw, icon: 'sound', label: u.t(ab.audioTesting ? 'about.audioTesting' : 'about.audioTest'), key: KEYS.audio, run: u.actions.audioTest, enabled: !ab.audioTesting });
}

function dialogFor(u, view) {
    const a = u.actions, cancel = { label: u.t('common.cancel'), key: KEYS.cancel, run: () => { view.dialog = null; if (a.focus) a.focus(view.lastFocus || initialFocus); } };
    if (view.dialog === 'allow') return { title: u.t('dialog.allow.title'), body: u.t('dialog.allow.body'), tone: 'warn',
        buttons: [Object.assign({ primary: true }, cancel), { label: u.t('dialog.allow.confirm'), key: KEYS.ok, tone: 'warn', run: () => {
            view.dialog = null;
            if (a.set) { a.set('allowWarned', true); a.set('driveMode', 'allow'); }
            if (a.focus) a.focus('set-driveMode');
        } }] };
    if (view.dialog === 'reset1') return { title: u.t('dialog.reset1.title'), body: u.t('dialog.reset1.body'),
        buttons: [Object.assign({ primary: true }, cancel), { label: u.t('dialog.reset1.confirm'), key: KEYS.ok, run: () => { open(u, view, 'reset2'); } }] };
    if (view.dialog === 'reset2') return { title: u.t('dialog.reset2.title'), body: u.t('dialog.reset2.body'), tone: 'crit',
        buttons: [Object.assign({ primary: true }, cancel), { label: u.t('dialog.reset2.confirm'), key: KEYS.ok, tone: 'crit', run: () => {
            view.dialog = 'reset'; view.reset = 'busy'; view.resetError = '';
            if (a.focus) a.focus(KEYS.ok);
            Promise.resolve(a.resetLampa ? a.resetLampa() : null).then(() => { view.reset = 'done'; u.changed(); },
                (e) => { view.reset = 'failed'; view.resetError = String(e && e.message || e || '').slice(0, 160); u.changed(); });
        } }] };
    if (view.dialog === 'reset') {
        const done = () => { view.dialog = null; view.reset = null; if (a.focus) a.focus(KEYS.reset); };
        // busy: no button that does nothing, a spinner next to the title instead
        if (view.reset === 'busy') return { title: u.t('dialog.reset.busy'), spinner: true, buttons: [] };
        // the raw error (backend text) is in view.resetError and in About, not in the dialog
        if (view.reset === 'failed') return { title: u.t('dialog.reset.failed'), body: u.t('dialog.reset.failedBody'), tone: 'crit', buttons: [{ label: u.t('common.ok'), key: KEYS.ok, primary: true, run: done }] };
        return { title: u.t('dialog.reset.done'), tone: 'ok', buttons: [{ label: u.t('common.ok'), key: KEYS.ok, primary: true, run: done }] };
    }
    return null;
}

function draw(cv, T, state, actions) {
    const u = W.ui(cv, T, state, actions), st = u.state;
    const view = st.view || create();
    const d = view.dialog ? dialogFor(u, view) : null;
    if (d) u.inert = true;
    else if (u.focus) view.lastFocus = u.focus;
    if (view.page === 'about') aboutPage(u, view); else mainPage(u, view);
    if (d) { u.inert = false; W.dialog(u, d); }
}

module.exports = { draw, create, back, focusFor, KEYS, SERVERS, initialFocus };
