'use strict';
// Home screen: the Lampa wordmark, a status chip, one large "Watch" card and
// two smaller cards (Wi-Fi, Settings), a hint line and Close.
//
// draw(cv, T, state, actions)
//   state = {
//     lang:    'ru' | 'en' | 'de'          (lampa_locale.language())
//     focus:   display.focusKey ('tgt:home-watch' or 'home-watch')
//     now:     ms (optional; spinners)
//     status:  status_model.evaluate() result {row, severity, chip:{text,tone,args}, overlay, banner, primary}
//     wifi:    wifiStatus {supported, ssid, saved, joining, connected, error, uplink, signal, ip} | null
//     server:  store.server URL ('http://lampa.mx/' | 'https://yumata.github.io/lampa/')
//     session: true when a Lampa page is alive (the card then says "Resume")
//   }
//   actions = { watch(), wifi(), settings(), close(), changed() }
// Targets (focus order): home-watch, home-wifi, home-settings, home-close.
// focusFor(status) -> the key the controller should start on (Wi-Fi when offline).

const W = require('./shell_widgets');
const wifiModel = require('./wifi_model');

const KEYS = { watch: 'home-watch', wifi: 'home-wifi', settings: 'home-settings', close: 'home-close' };
const initialFocus = KEYS.watch;

// Where the controller should start for a status_model result: offline rows put
// the Wi-Fi card first (its primary action is 'wifi'), everything else Watch.
function focusFor(status) {
    return status && (status.primary === 'wifi' || status.row === 5) ? KEYS.wifi : KEYS.watch;
}

function host(url) {
    const m = /^https?:\/\/([^/]+)(\/[^?#]*)?/i.exec(String(url || ''));
    if (!m) return 'lampa.mx';
    const path = (m[2] || '').replace(/\/+$/, '');
    return m[1] + (path && m[1] !== 'lampa.mx' ? path : '');
}

function wifiLine(u, wifi) {
    if (!wifi) return { text: u.t('home.wifi.off'), level: 0 };
    if (wifi.supported === false) return { text: u.t('home.wifi.unsupported'), level: 0 };
    if (wifi.joining) return { text: u.t('home.wifi.joining'), level: 0 };
    const online = wifi.uplink ? wifi.uplink === 'online' : wifi.connected === true;
    if (wifi.ssid && (wifi.connected || online)) {
        const level = typeof wifi.signal === 'number' ? wifiModel.bars(wifi.signal) : 4;
        return { text: online ? wifi.ssid : u.t('home.wifi.noInternet', { ssid: wifi.ssid }), level: level, tone: online ? null : 'warn' };
    }
    return { text: u.t('home.wifi.off'), level: 0 };
}

function smallCard(u, x, y, w, h, key, iconName, iconOpts, title, sub, run, subTone) {
    const T = u.T, focus = u.focus === key;
    W.surface(u, x, y, w, h, { focus: focus });
    // same 88 px disc as the Watch card's play button, so the three cards share one rhythm
    u.cv.circle(x + 48 + 44, y + 48 + 44, 44, focus ? T.discHi : T.disc);
    W.icon(u, iconName, x + 48 + 44, y + 48 + 44, 44, T.text, iconOpts);
    W.text(u, W.fit(u, title, T.size.h2, w - 96, 'bold'), x + 48, y + h - 84, T.size.h2, T.text, { font: 'bold' });
    W.text(u, W.fit(u, sub, T.size.body, w - 96), x + 48, y + h - 44, T.size.body, subTone ? W.toneColor(T, subTone) : T.dim);
    W.target(u, x, y, w, h, run, key);
}

function draw(cv, T, state, actions) {
    const u = W.ui(cv, T, state, actions), a = u.actions, st = u.state;
    const H = cv.h + (cv.extra || 0), m = T.margin;
    const status = st.status || null;

    // wordmark + status chip
    W.text(u, u.t('app.title'), m, 92, T.size.hero, T.text, { font: 'bold' });
    if (status && status.chip) W.chip(u, T.W - m, 72, u.t(status.chip.text, status.chip.args), status.chip.tone);

    // cards
    const y = 140, h = 324, heroW = 752, smallW = (T.W - 2 * m - heroW - 2 * T.gutter) / 2;
    const heroFocus = u.focus === KEYS.watch;
    cv.roundRect(m, y, heroW, h, T.r.card, heroFocus ? T.accentSoftHi : T.accentSoft);
    cv.circle(m + 48 + 44, y + 48 + 44, 44, T.accent);
    W.icon(u, 'play', m + 48 + 44 + 4, y + 48 + 44, 46, T.accentInk);
    W.text(u, u.t(st.session ? 'home.resume' : 'home.watch'), m + 48, y + h - 84, T.size.title, T.text, { font: 'bold' });
    // the service rows (1-4) explain themselves on the card; otherwise the server
    const ov = status && status.row >= 1 && status.row <= 4 && status.overlay;
    if (ov) W.text(u, W.fit(u, u.t(ov.title, ov.args), T.size.body, heroW - 96), m + 48, y + h - 44, T.size.body, W.toneColor(T, status.severity === 'crit' ? 'crit' : 'warn'));
    else W.text(u, W.fit(u, host(st.server), T.size.body, heroW - 96), m + 48, y + h - 44, T.size.body, T.dim);
    W.target(u, m, y, heroW, h, a.watch, KEYS.watch);

    const wl = wifiLine(u, st.wifi);
    const x1 = m + heroW + T.gutter, x2 = x1 + smallW + T.gutter;
    smallCard(u, x1, y, smallW, h, KEYS.wifi, wl.level ? 'wifi' : 'wifiOff', { level: wl.level }, u.t('home.wifi'), wl.text, a.wifi, wl.tone);
    smallCard(u, x2, y, smallW, h, KEYS.settings, 'sliders', null, u.t('home.settings'), u.t('home.settings.sub'), a.settings);

    // hint + close
    const by = H - 24 - T.ctlH, closeW = 220;
    W.text(u, W.fit(u, u.t('home.hint'), T.size.caption, T.W - 2 * m - closeW - 40), m, W.mid(by + T.ctlH / 2, T.size.caption), T.size.caption, T.faint);
    W.button(u, { x: T.W - m - closeW, y: by, w: closeW, label: u.t('home.close'), icon: 'close', key: KEYS.close, run: a.close });
}

module.exports = { draw, KEYS, initialFocus, focusFor, host };
