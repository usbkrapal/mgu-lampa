'use strict';
// wifi_model.js - pure Wi-Fi helpers and the connect state machine (ARCHITECTURE §5.4).
// Networks come from the backend wifiScan/wifiStatus results (mgu-uplink through our broker):
//   network {ssid, signal(dBm), secure, saved, current}
//   status  {supported, shared, ssid, saved, savedList?, joining, connected, error,
//            link?, uplink?, signal?, ip?}
// The state machine never talks to the backend: methods return an action for the frontend
// to run ({op:'wifiScan'} | {op:'wifiConnect', ssid, password} | {op:'wifiReconnect'}) and the
// frontend reports results back (scanDone/scanFailed/connectFailed/status/tick).
//   idle -> scanning -> list -> (secure & unsaved ? password : connecting) -> connecting
//        -> connected | failed(errorKey) -> list
// Texts are locale keys (locale_keys_models.json).

const CONNECT_TIMEOUT_MS = 40000;
const POLL_OPEN_MS = 2500;
const POLL_IDLE_MS = 10000;
const PAGE_SIZE = 6;
const MAX_NETWORKS = 32;

function bars(dBm) {
    if (typeof dBm !== 'number' || !isFinite(dBm)) return 0;
    if (dBm >= -55) return 4;
    if (dBm >= -65) return 3;
    if (dBm >= -75) return 2;
    if (dBm >= -85) return 1;
    return 0;
}

function utf8Length(s) { return Buffer.byteLength(String(s), 'utf8'); }

function validateSsid(ssid) {
    if (typeof ssid !== 'string') return false;
    const n = utf8Length(ssid);
    return n >= 1 && n <= 32 && !/[\u0000-\u001f\u007f]/.test(ssid);
}

function validatePsk(psk) { return typeof psk === 'string' && /^[\x20-\x7e]{8,63}$/.test(psk); }

function securityKey(net) { return net && net.secure ? 'wifi.secure' : 'wifi.open'; }

function normalizeNetwork(n) {
    if (!n || typeof n !== 'object' || !validateSsid(n.ssid)) return null;
    let signal = typeof n.signal === 'number' && isFinite(n.signal) ? Math.round(n.signal) : -127;
    signal = Math.max(-127, Math.min(0, signal));
    return { ssid: n.ssid, signal: signal, secure: n.secure !== false, saved: n.saved === true, current: n.current === true };
}

// Sanitize + dedupe (strongest entry per SSID; flags OR-ed) + sort: current, saved, signal.
// status (optional) marks the current SSID and saved SSIDs (savedList) too.
function sortNetworks(list, status) {
    const saved = status && Array.isArray(status.savedList) ? status.savedList : [];
    const current = status && status.connected && typeof status.ssid === 'string' ? status.ssid : null;
    const by = {}, order = [];
    for (const raw of Array.isArray(list) ? list : []) {
        const n = normalizeNetwork(raw);
        if (!n) continue;
        if (n.ssid === current) n.current = true;
        if (saved.indexOf(n.ssid) >= 0) n.saved = true;
        const had = by[n.ssid];
        if (!had) { by[n.ssid] = n; order.push(n.ssid); continue; }
        const best = n.signal > had.signal ? n : had;
        by[n.ssid] = { ssid: n.ssid, signal: best.signal, secure: best.secure, saved: had.saved || n.saved, current: had.current || n.current };
    }
    const out = order.map(s => by[s]);
    out.sort((a, b) => (b.current - a.current) || (b.saved - a.saved) || (b.signal - a.signal) || (a.ssid < b.ssid ? -1 : a.ssid > b.ssid ? 1 : 0));
    return out.slice(0, MAX_NETWORKS);
}

function page(list, index, size) {
    size = size > 0 ? size : PAGE_SIZE;
    const pages = Math.max(1, Math.ceil((list ? list.length : 0) / size));
    const i = Math.max(0, Math.min(pages - 1, index | 0));
    return { items: (list || []).slice(i * size, i * size + size), page: i, pages: pages };
}

function pollInterval(screenOpen) { return screenOpen ? POLL_OPEN_MS : POLL_IDLE_MS; }

// Backend / uplink error text -> locale key.
function errorKey(err, ctx) {
    const s = String(err && err.message || err || '').toLowerCase();
    if (!s) return 'wifi.err.generic';
    if (s === 'timeout') return 'wifi.err.timeout';
    if (/password|psk|passphrase|auth|4-way|handshake|wrong[- ]key/.test(s)) return 'wifi.err.password';
    if (/uplink not (started|answering)|control\.sock|enoent|econnrefused|not available|unsupported/.test(s)) return 'wifi.err.uplink';
    if (/not found|no such|out of range|unavailable network/.test(s)) return 'wifi.err.notFound';
    if (ctx && ctx.open) return 'wifi.err.openNeedsStore';
    return 'wifi.err.generic';
}

class WifiFlow {
    constructor(opts) {
        opts = opts || {};
        this.now = typeof opts.now === 'function' ? opts.now : Date.now;
        this.timeoutMs = opts.timeoutMs > 0 ? opts.timeoutMs : CONNECT_TIMEOUT_MS;
        this.state = 'idle';
        this.networks = [];
        this.status = null;
        this.target = null;      // {ssid, secure, saved}
        this.errorKey = null;
        this.since = this.now();
        this.baseError = '';
    }
    _go(state) { this.state = state; this.since = this.now(); }
    view() {
        return { state: this.state, networks: this.networks, target: this.target, errorKey: this.errorKey,
            status: this.status, busy: this.state === 'scanning' || this.state === 'connecting' };
    }
    scan() {
        if (this.state === 'scanning' || this.state === 'connecting') return null;
        this.errorKey = null;
        this._go('scanning');
        return { op: 'wifiScan' };
    }
    scanDone(result) {
        if (this.state !== 'scanning') return;
        this.networks = sortNetworks(result && result.networks, this.status);
        this._go('list');
    }
    scanFailed(err) {
        if (this.state !== 'scanning') return;
        this.errorKey = errorKey(err);
        this._go('list');
    }
    // A network row was picked. Returns the action to run, or null when a password is needed.
    select(net) {
        if (this.state === 'scanning' || this.state === 'connecting') return null;
        const n = normalizeNetwork(net);
        if (!n) return null;
        this.target = { ssid: n.ssid, secure: n.secure, saved: n.saved };
        this.errorKey = null;
        if (n.secure && !n.saved) { this._go('password'); return null; }
        return this._connect(null);
    }
    submitPassword(password) {
        if (this.state !== 'password' || !this.target) return null;
        if (!validatePsk(password)) { this.errorKey = 'wifi.err.pskFormat'; return null; }
        return this._connect(password);
    }
    reconnect() {
        if (this.state === 'scanning' || this.state === 'connecting') return null;
        const st = this.status || {};
        const ssid = (Array.isArray(st.savedList) && st.savedList[0]) || st.ssid || '';
        this.target = ssid ? { ssid: ssid, secure: true, saved: true } : null;
        this.errorKey = null;
        this.baseError = String(st.error || '');
        this._go('connecting');
        return { op: 'wifiReconnect' };
    }
    cancel() {
        if (this.state === 'password' || this.state === 'failed' || this.state === 'connected') { this.target = this.state === 'connected' ? this.target : null; this._go('list'); }
    }
    _connect(password) {
        this.baseError = String(this.status && this.status.error || '');
        this._go('connecting');
        return { op: 'wifiConnect', ssid: this.target.ssid, password: password };
    }
    // The connect/reconnect request itself was rejected by the backend/broker/uplink.
    connectFailed(err) {
        if (this.state !== 'connecting') return;
        this.errorKey = errorKey(err, { open: !!(this.target && !this.target.secure && !this.target.saved) });
        this._go('failed');
    }
    // Every wifiStatus result (polled).
    onStatus(st) {
        if (!st || typeof st !== 'object') return;
        this.status = st;
        if (this.state !== 'connecting') return;
        const ssidOk = !this.target || !st.ssid || st.ssid === this.target.ssid;
        if (st.connected === true && ssidOk) { this.errorKey = null; this._go('connected'); return; }
        const e = String(st.error || '');
        if (e && e !== this.baseError) {
            this.errorKey = errorKey(e, { open: !!(this.target && !this.target.secure && !this.target.saved) });
            this._go('failed');
        }
    }
    tick() {
        if (this.state === 'connecting' && this.now() - this.since >= this.timeoutMs) {
            this.errorKey = 'wifi.err.timeout';
            this._go('failed');
        }
    }
}

module.exports = {
    bars: bars, validateSsid: validateSsid, validatePsk: validatePsk, securityKey: securityKey,
    normalizeNetwork: normalizeNetwork, sortNetworks: sortNetworks, page: page, pollInterval: pollInterval,
    errorKey: errorKey, WifiFlow: WifiFlow,
    CONNECT_TIMEOUT_MS: CONNECT_TIMEOUT_MS, POLL_OPEN_MS: POLL_OPEN_MS, POLL_IDLE_MS: POLL_IDLE_MS, PAGE_SIZE: PAGE_SIZE
};
