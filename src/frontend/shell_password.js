'use strict';
// Wi-Fi password entry: network name, the password field, hints and buttons
// on the left; the on-screen keyboard (shell_keyboard) on the right.
// The password is checked like wifi_model.validatePsk (8..63 printable ASCII)
// before Connect is enabled; it is never logged and never drawn as text unless
// the user chose Show.
//
//   create(ssid, {layouts, layout}) -> view {ssid, password, show, kb, sentLength}
//     sentLength: length of the password just sent (the text itself is already gone);
//     while busy the field shows that many dots, faint and without a caret
//   clear(view)                         forget the typed password
//   draw(cv, T, state, actions)
//     state   = { lang, focus, now,
//                 view:     the object from create() (the screen edits it),
//                 busy:     a connect is running (WifiFlow state 'connecting'),
//                 errorKey: WifiFlow errorKey (e.g. 'wifi.err.password') | null }
//     actions = { back(), connect(password), changed() }
// Targets (focus order): back, the keyboard keys (kb-*), pw-show, pw-cancel, pw-connect.

const W = require('./shell_widgets');
const KB = require('./shell_keyboard');
const M = require('./wifi_model');

const KEYS = { back: 'back', show: 'pw-show', cancel: 'pw-cancel', connect: 'pw-connect' };
const initialFocus = 'kb-1-0';
const MAX = 63;

// A WPA password is 8..63 printable ASCII characters, so the password keyboard
// offers only Latin letters (with Shift for capitals), digits and symbols.
// Cyrillic can never be part of a valid Wi-Fi password.
const PASSWORD_LAYOUTS = ['en', 'sym'];

function create(ssid, kbOpts) {
    const o = kbOpts || {};
    const layouts = (Array.isArray(o.layouts) ? o.layouts : PASSWORD_LAYOUTS).filter((l) => PASSWORD_LAYOUTS.indexOf(l) >= 0);
    const kb = KB.create({ layouts: layouts.length ? layouts : PASSWORD_LAYOUTS, layout: o.layout });
    return { ssid: String(ssid == null ? '' : ssid), password: '', show: false, kb: kb, sentLength: 0 };
}

function clear(view) { if (view) { view.password = ''; view.show = false; view.sentLength = 0; } }

function field(u, x, y, w, h, view, busy) {
    const T = u.T, pw = view.password, cv = u.cv;
    cv.roundRect(x, y, w, h, T.r.field, '#ffffff0a');
    cv.strokeRoundRect(x, y, w, h, T.r.field, 2, busy ? T.line : T.accent);
    const cy = y + h / 2, pad = 28, inner = w - 2 * pad - 14;
    let end = x + pad;
    if (busy && !pw) {
        // sent: the same number of dots, faint, no caret (typing is ignored now)
        const step = 22, n = Math.min(view.sentLength || 0, Math.floor(inner / step));
        for (let i = 0; i < n; i++) cv.circle(x + pad + 7 + i * step, cy, 7, T.faint);
        return;
    }
    if (!pw) {
        W.text(u, W.fit(u, u.t('password.placeholder'), T.size.body, inner), x + pad + 10, W.mid(cy, T.size.body), T.size.body, T.faint);
    } else if (view.show) {
        // the tail stays visible: drop characters from the front
        let s = pw, cut = false;
        while (s.length > 1 && W.width(u, (cut ? '…' : '') + s, T.size.value) > inner) { s = s.slice(1); cut = true; }
        const shown = (cut ? '…' : '') + s;
        end += W.text(u, shown, x + pad, W.mid(cy, T.size.value), T.size.value, T.text);
    } else {
        const step = 22, fitN = Math.floor(inner / step), n = Math.min(pw.length, fitN);
        for (let i = 0; i < n; i++) cv.circle(x + pad + 7 + i * step, cy, 7, T.text);
        end += n * step - 6;
    }
    // caret
    cv.roundRect(pw ? end + 4 : x + pad, cy - 20, 3, 40, 1.5, T.accent);
}

function draw(cv, T, state, actions) {
    const u = W.ui(cv, T, state, actions), st = u.state, a = u.actions;
    const view = st.view || create('');
    const H = cv.h + (cv.extra || 0), m = T.margin, colW = 464, kx = m + colW + 56;
    const busy = !!st.busy;

    W.header(u, u.t('password.title'), a.back, { maxW: colW - 100 });

    // keyboard first in the focus order: it is what the knob is for here
    const type = (ch) => { if (!busy && view.password.length < MAX) { view.password += ch; view.sentLength = 0; } };
    const backspace = () => { if (!busy) view.password = Array.from(view.password).slice(0, -1).join(''); };
    KB.drawIn(u, view.kb, { x: kx, y: 24, w: T.W - m - kx, h: H - 48 }, { type: type, backspace: backspace });

    W.text(u, u.t('password.network'), m, 150, T.size.caption, T.faint);
    W.text(u, W.fit(u, view.ssid, T.size.h2, colW, 'bold'), m, 190, T.size.h2, T.text, { font: 'bold' });

    field(u, m, 216, colW, 84, view, busy);

    // one hint line: error > non-ASCII > length
    const pw = view.password, valid = M.validatePsk(pw), n = Array.from(pw).length;
    let hint = u.t(valid ? 'password.countOk' : 'password.count', { n: n }), tone = valid ? 'ok' : 'dim';
    if (/[^\x20-\x7e]/.test(pw)) { hint = u.t('password.ascii'); tone = 'warn'; }
    else if (st.errorKey && !busy) { hint = u.t(st.errorKey); tone = 'crit'; }
    if (busy) { hint = u.t('password.connecting'); tone = 'accent'; }
    W.text(u, W.fit(u, hint, T.size.caption, colW), m, 340, T.size.caption, W.toneColor(T, tone));

    W.button(u, { x: m, y: 368, w: colW, label: u.t(view.show ? 'password.hide' : 'password.show'), key: KEYS.show, enabled: !busy, run: () => { view.show = !view.show; } });
    const by = H - 24 - T.ctlH, cw = 180;
    W.button(u, { x: m, y: by, w: cw, label: u.t('common.cancel'), key: KEYS.cancel, run: a.back });
    W.button(u, { x: m + cw + 16, y: by, w: colW - cw - 16, label: u.t(busy ? 'password.connecting' : 'password.connect'), key: KEYS.connect, primary: true,
        enabled: valid && !busy, run: () => a.connect && a.connect(view.password) });
}

module.exports = { draw, create, clear, KEYS, initialFocus };
