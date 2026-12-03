'use strict';
// Wi-Fi screen: connection card on the left, nearby networks on the right.
//
// draw(cv, T, state, actions)
//   state = {
//     lang, focus, now
//     wifi:     wifiStatus {supported, ssid, saved, savedList, joining, connected, error,
//                           link, uplink, signal, ip, capabilities?:{forget}} | null
//     flow:     WifiFlow.view() {state, networks, target, errorKey, busy} | null
//               (wifi_model.js; when absent, `networks` and `scanning` are used)
//     networks: [{ssid, signal, secure, saved, current}]   (sorted, wifi_model.sortNetworks)
//     scanning: bool
//     page:     page index (wifi_model.page, 6 rows a page)
//     probe:    last 'network' probe {dns, https, status, error} | null
//     checking: an internet check is running
//     canForget: the uplink supports forget (else wifi.capabilities.forget)
//   }
//   actions = { back(), scan(), select(net), reconnect(), forget(), check(), page(index), changed() }
// Targets (focus order): back, wifi-prev, wifi-next, wifi-scan, one per network row
// ('wifi-net:' + ssid), then wifi-check | wifi-reconnect, wifi-forget.

const W = require('./shell_widgets');
const M = require('./wifi_model');

const KEYS = { back: 'back', scan: 'wifi-scan', prev: 'wifi-prev', next: 'wifi-next', check: 'wifi-check', reconnect: 'wifi-reconnect', forget: 'wifi-forget', net: 'wifi-net:' };
const ROWS = M.PAGE_SIZE || 6;

function initialFocus(state) {
    const nets = list(state || {});
    return nets.length ? KEYS.net + nets[0].ssid : KEYS.scan;
}

function list(st) { return (st.flow && st.flow.networks) || st.networks || []; }
function scanning(st) { return st.flow ? st.flow.state === 'scanning' : !!st.scanning; }

function connection(u) {
    const st = u.state, w = st.wifi || {}, flow = st.flow || {};
    const online = w.uplink ? w.uplink === 'online' : w.connected === true;
    if (st.wifi && w.supported === false) return { label: u.t('wifi.state.unsupported'), tone: 'crit', ssid: '' };
    if (flow.state === 'connecting' || w.joining) return { label: u.t('wifi.state.joining'), tone: 'warn', ssid: (flow.target && flow.target.ssid) || w.ssid || '' };
    if (flow.state === 'failed') return { label: u.t('wifi.state.error'), tone: 'crit', ssid: (flow.target && flow.target.ssid) || '' };
    if (w.connected && online) return { label: u.t('wifi.state.online'), tone: 'ok', ssid: w.ssid || '', on: true };
    if (w.connected) return { label: u.t('wifi.state.connected'), tone: 'warn', ssid: w.ssid || '', on: true };
    return { label: u.t('wifi.state.off'), tone: 'dim', ssid: (w.savedList && w.savedList[0]) || '' };
}

function statusCard(u, x, y, w, h) {
    const T = u.T, st = u.state, wf = st.wifi || {}, c = connection(u), pad = 40, a = u.actions;
    W.surface(u, x, y, w, h);
    let ty = y + 64;
    u.cv.circle(x + pad + 7, ty - 11, 7, W.toneColor(T, c.tone));
    W.text(u, W.fit(u, c.label, T.size.h2, w - 2 * pad - 30, 'bold'), x + pad + 30, ty, T.size.h2, T.text, { font: 'bold' });
    ty += 52;
    W.text(u, W.fit(u, c.ssid || u.t('wifi.noNetwork'), T.size.value, w - 2 * pad), x + pad, ty, T.size.value, c.ssid ? T.text : T.faint);
    ty += 14;
    const lines = [];
    if (c.on && typeof wf.signal === 'number') lines.push({ bars: M.bars(wf.signal), text: u.t('wifi.signal', { dbm: String(wf.signal).replace('-', '–') }) });
    if (c.on && wf.ip) lines.push({ text: u.t('wifi.ip', { ip: wf.ip }) });
    if (c.on) {
        const p = st.probe;
        if (st.checking) lines.push({ text: u.t('wifi.internet.checking') });
        else if (p && p.https === true) lines.push({ text: u.t('wifi.internet.ok'), tone: 'ok' });
        else if (p && p.https === false) lines.push({ text: u.t('wifi.internet.no'), tone: 'warn' });
    }
    lines.forEach((l) => {
        ty += 38;
        let tx = x + pad;
        if (l.bars != null) tx += W.bars(u, tx, ty - 2, l.bars, { h: 20, w: 5, gap: 3 }) + 12;
        W.text(u, W.fit(u, l.text, T.size.caption, x + w - pad - tx), tx, ty, T.size.caption, l.tone ? W.toneColor(T, l.tone) : T.dim);
    });
    // error: model error key first, then the uplink's own text
    const errKey = st.flow && st.flow.errorKey;
    const err = errKey ? u.t(errKey) : (!c.on && wf.error ? String(wf.error) : '');
    const buttons = [];
    if (wf.supported !== false && st.wifi) {
        if (c.on && a.check) buttons.push({ label: u.t('wifi.check'), key: KEYS.check, run: a.check, enabled: !st.checking });
        else if (!c.on && wf.saved && c.tone !== 'warn' && a.reconnect) buttons.push({ label: u.t('wifi.reconnect'), key: KEYS.reconnect, run: a.reconnect, primary: true });
        const canForget = st.canForget != null ? !!st.canForget : !!(wf.capabilities && wf.capabilities.forget);
        if (canForget && wf.saved && a.forget) buttons.push({ label: u.t('wifi.forget'), key: KEYS.forget, run: a.forget });
    }
    const by0 = y + h - 32 - buttons.length * T.ctlH - Math.max(0, buttons.length - 1) * 12;
    if (err) {
        const errLines = W.wrap(u, err, T.size.caption, w - 2 * pad, 2);
        const ey = Math.min(ty + 44, by0 - 24 - (errLines.length - 1) * 30);
        errLines.forEach((line, i) => W.text(u, line, x + pad, ey + i * 30, T.size.caption, T.warn));
    }
    buttons.forEach((b, i) => W.button(u, Object.assign({ x: x + 24, y: by0 + i * (T.ctlH + 12), w: w - 48, align: 'left' }, b)));
}

function netRow(u, x, y, w, h, net, last) {
    const T = u.T, key = KEYS.net + net.ssid, focus = u.focus === key;
    if (focus) u.cv.roundRect(x + 8, y + 4, w - 16, h - 8, T.r.control, T.surfaceHi);
    else if (!last) u.cv.fillRect(x + 32, y + h - 1, w - 64, 1, T.line);
    const cy = y + h / 2;
    W.bars(u, x + 32, cy + 12, M.bars(net.signal), { h: 24, w: 6, gap: 4 });
    // meta, right to left
    let rx = x + w - 32;
    const meta = (str, color) => { const s = W.fit(u, str, T.size.caption, 220); const tw = W.width(u, s, T.size.caption); W.text(u, s, rx - tw, W.mid(cy, T.size.caption), T.size.caption, color); rx -= tw + 20; };
    if (net.current) {
        meta(u.t('wifi.current'), T.accent);
        W.icon(u, 'check', rx - 12, cy, 24, T.accent); rx -= 44;
    } else {
        if (net.secure) { W.icon(u, 'lock', rx - 11, cy, 24, T.faint); rx -= 44; } else meta(u.t('wifi.open'), T.faint);
        if (net.saved) meta(u.t('wifi.saved'), T.dim);
    }
    const tx = x + 92, f = net.current ? 'bold' : 'regular';
    W.text(u, W.fit(u, net.ssid, T.size.value, rx - tx - 8, f), tx, W.mid(cy, T.size.value), T.size.value, T.text, { font: f });
    W.target(u, x + 8, y + 2, w - 16, h - 4, () => u.actions.select && u.actions.select(net), key);
}

function listCard(u, x, y, w, h, pg) {
    const T = u.T, st = u.state;
    W.surface(u, x, y, w, h);
    const nets = pg.items, cx = x + w / 2, cy = y + h / 2;
    if (st.wifi && st.wifi.supported === false) {
        W.icon(u, 'wifiOff', cx, cy - 70, 56, T.faint);
        W.text(u, u.t('wifi.state.unsupported'), cx, cy + 20, T.size.h2, T.text, { font: 'bold', align: 'center' });
        W.text(u, W.fit(u, u.t('wifi.unsupported.sub'), T.size.body, w - 96), cx, cy + 62, T.size.body, T.dim, { align: 'center' });
        return;
    }
    if (!nets.length && scanning(st)) {
        W.spinner(u, cx, cy - 64, 30);
        W.text(u, u.t('wifi.list.scanning'), cx, cy + 20, T.size.h2, T.text, { font: 'bold', align: 'center' });
        W.text(u, u.t('wifi.list.scanning.sub'), cx, cy + 62, T.size.body, T.dim, { align: 'center' });
        return;
    }
    if (!nets.length) {
        W.icon(u, 'wifiOff', cx, cy - 70, 56, T.faint);
        W.text(u, u.t('wifi.list.empty'), cx, cy + 20, T.size.h2, T.text, { font: 'bold', align: 'center' });
        W.wrap(u, u.t('wifi.list.empty.sub'), T.size.body, w - 160, 2).forEach((line, i) => W.text(u, line, cx, cy + 62 + i * 34, T.size.body, T.dim, { align: 'center' }));
        return;
    }
    const rh = Math.floor((h - 8) / ROWS);
    nets.forEach((net, i) => netRow(u, x, y + 4 + i * rh, w, rh, net, i === nets.length - 1));
}

function draw(cv, T, state, actions) {
    const u = W.ui(cv, T, state, actions), a = u.actions, st = u.state;
    const H = cv.h + (cv.extra || 0), m = T.margin;
    const pg = M.page(list(st), st.page || 0, ROWS);

    W.header(u, u.t('wifi.title'), a.back, { maxW: 420 });
    // header right: pager + refresh
    const busy = scanning(st) || !!(st.flow && st.flow.busy);
    const scanW = 252, s = T.ctlH;
    if (pg.pages > 1) {          // left to right: prev, "n of m", next, then refresh
        const label = u.t('wifi.page', { n: pg.page + 1, total: pg.pages });
        const lw = Math.ceil(W.width(u, label, T.size.body)) + 32;
        const px = T.W - m - scanW - 24 - s - lw - s;
        W.button(u, { x: px, y: 20, w: s, icon: 'prev', key: KEYS.prev, run: () => a.page && a.page(pg.page - 1), enabled: pg.page > 0 });
        W.text(u, label, px + s + lw / 2, W.mid(56, T.size.body), T.size.body, T.dim, { align: 'center' });
        W.button(u, { x: px + s + lw, y: 20, w: s, icon: 'next', key: KEYS.next, run: () => a.page && a.page(pg.page + 1), enabled: pg.page < pg.pages - 1 });
    }
    W.button(u, { x: T.W - m - scanW, y: 20, w: scanW, icon: 'refresh', label: u.t(busy && scanning(st) ? 'wifi.scanning' : 'wifi.scan'), key: KEYS.scan, run: a.scan,
        enabled: !busy && !(st.wifi && st.wifi.supported === false) });

    const top = T.top, h = H - 24 - top, leftW = 520;
    // the list registers its rows before the card's buttons: turning the knob
    // reaches the networks first
    listCard(u, m + leftW + T.gutter, top, T.W - 2 * m - leftW - T.gutter, h, pg);
    statusCard(u, m, top, leftW, h);
}

module.exports = { draw, KEYS, initialFocus };
