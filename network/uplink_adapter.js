'use strict';
// Adapter for the official shared uplink (mgu-uplink, robertnisipeanu/mgu-store
// native/mgu-uplink). Fork of pllanaio/mgu-browser network/uplink_adapter.js
// (MIT). Changes: paths from identity.json, extended status, open networks
// (wifi-connect without psk), wifi-forget (capability-gated, docs/UPLINK.md),
// serialized uplink requests, English messages.
// This module never associates a radio, applies routes or changes the system
// resolver. The root broker authenticates its caller before invoking it.
const fs = require('fs'), net = require('net'), path = require('path');
const profile = require('./wifi_profile');

const MSG = {
    noAnswer: 'Uplink not answering',
    notStarted: 'Uplink not started',
    badReply: 'Bad uplink reply',
    incomplete: 'Incomplete uplink reply',
    failed: 'Uplink request failed',
    noSaved: 'No saved network',
    forgetUnsupported: 'Forget is not supported by this mgu-uplink',
    dns: 'DNS for the shared uplink could not be updated'
};
// wifi-forget exists since mgu-uplink 0.7.0 (docs/UPLINK.md).
const FORGET_SINCE = [0, 7, 0];

function readJson(file, max) {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
        const st = fs.fstatSync(fd);
        if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid() || st.size > max) throw new Error('Unsafe uplink state');
        return JSON.parse(fs.readFileSync(fd, 'utf8'));
    } finally { fs.closeSync(fd); }
}
function request(socketPath, message) {
    return new Promise((resolve, reject) => {
        const socket = net.createConnection(socketPath); let data = '', done = false;
        const finish = (e, value) => { if (done) return; done = true; clearTimeout(timer); socket.destroy(); message.psk = null; if (e) reject(e); else resolve(value); };
        const timer = setTimeout(() => finish(new Error(MSG.noAnswer)), 3500);
        socket.on('error', () => finish(new Error(MSG.notStarted)));
        socket.on('connect', () => { socket.write(JSON.stringify(message) + '\n'); message.psk = null; });
        socket.on('data', chunk => {
            data += chunk.toString('utf8');
            if (Buffer.byteLength(data) > 8192) return finish(new Error(MSG.badReply));
            if (data.indexOf('\n') >= 0) {
                let r;
                try { r = JSON.parse(data); } catch (e) { return finish(new Error(MSG.badReply)); }
                if (!r || r.ok !== true) return finish(new Error(String((r && r.error) || MSG.failed).replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 256)));
                finish(null, r);
            }
        });
        socket.on('end', () => { if (!done) finish(new Error(MSG.incomplete)); });
    });
}
function cleanSsid(s) { return typeof s === 'string' && s.length > 0 && Buffer.byteLength(s) <= 32 && !/[\x00-\x1f\x7f]/.test(s); }
function clampSignal(v) { return typeof v === 'number' && isFinite(v) ? Math.max(-127, Math.min(0, Math.round(v))) : null; }
function networks(state) {
    const list = ((state && state.wifi) || {}).networks;
    return (Array.isArray(list) ? list : []).filter(n => n && cleanSsid(n.ssid)).slice(0, 32).map(n => ({
        ssid: n.ssid, signal: clampSignal(n.signal) === null ? -127 : clampSignal(n.signal),
        secure: !!n.secure, saved: !!n.saved, current: !!n.current, frequency: 0
    }));
}
function resolver(lease) {
    if (!lease || !Array.isArray(lease.dns) || !net.isIP(lease.ip)) return null;
    const dns = lease.dns.slice(0, 3);
    if (!dns.length || dns.some(ip => typeof ip !== 'string' || !net.isIP(ip))) return null;
    return dns.map(ip => 'nameserver ' + ip + '\n').join('') + 'options timeout:2 attempts:2\n';
}
function writeOwned(file, data, mode, gid) {
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, mode);
    try {
        const st = fs.fstatSync(fd);
        if (!st.isFile() || st.uid !== process.getuid() || st.nlink !== 1) throw new Error('Unsafe network output');
        fs.ftruncateSync(fd, 0); fs.writeSync(fd, data); fs.fchownSync(fd, process.getuid(), gid); fs.fchmodSync(fd, mode);
    } finally { fs.closeSync(fd); }
}
function parseVersion(text) {
    const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(text || ''));
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
function versionAtLeast(v, min) {
    for (let i = 0; i < 3; i++) { if (v[i] !== min[i]) return v[i] > min[i]; }
    return true;
}
// Installed mgu-uplink version from mgu-deploy's /var/opt/<id>/current link,
// or null when it cannot be told.
function installedUplinkVersion(link) {
    try { const m = /\/versions\/(\d+\.\d+\.\d+)\/?$/.exec(fs.realpathSync(link || '/var/opt/mgu-uplink/current')); return m ? m[1] : null; } catch (e) { return null; }
}

class UplinkAdapter {
    constructor(base, options) {
        options = options || {}; this.base = base; this.shared = true; this.error = '';
        this.statusFile = options.statusFile || '/run/mgu-uplink/status.json';
        this.leaseFile = options.leaseFile || '/run/mgu-uplink/lease.json';
        this.socket = options.socket || '/run/mgu-uplink/ctl.sock';
        if (options.group === undefined) throw new Error('Network status group required');
        this.group = options.group; this.resolverGroup = options.resolverGroup === undefined ? 0 : options.resolverGroup;
        this.send = options.request || (m => request(this.socket, m));
        this.wait = options.wait || (ms => new Promise(r => setTimeout(r, ms)));
        const version = options.uplinkVersion !== undefined ? options.uplinkVersion : installedUplinkVersion();
        const parsed = parseVersion(version);
        this.uplinkVersion = parsed ? version : null;
        // Unknown version: the Store dependency (>= 0.7.3) already guarantees forget;
        // an "unknown op" reply still switches it off at run time.
        this.forgetSupported = parsed ? versionAtLeast(parsed, FORGET_SINCE) : true;
        this.queue = Promise.resolve();
        this.lastSync = '';
        if (options.watch !== false) { this.timer = setInterval(() => this.syncLease(), 2000); this.timer.unref(); this.syncLease(); }
    }
    // One uplink operation at a time: a second scan/connect waits for the first.
    serial(fn) {
        const run = this.queue.then(fn, fn);
        this.queue = run.then(() => {}, () => {});
        return run;
    }
    readState() { try { return readJson(this.statusFile, 131072); } catch (e) { return { state: 'down', wifi: {}, error: MSG.notStarted }; } }
    readLease() { try { return readJson(this.leaseFile, 16384); } catch (e) { return null; } }
    status() {
        const s = this.readState(), w = (s && typeof s.wifi === 'object' && s.wifi) || {};
        const saved = Array.isArray(w.saved) ? w.saved.filter(cleanSsid).slice(0, 32) : [];
        const ssid = cleanSsid(w.ssid) ? w.ssid : saved[0] || '';
        const current = networks(s).filter(n => n.current)[0];
        let signal = clampSignal(w.signal);
        if (signal === null && current) signal = current.signal;
        const lease = s.state === 'online' ? this.readLease() : null;
        const ip = lease && net.isIP(lease.ip) ? lease.ip : (typeof w.ip === 'string' && net.isIP(w.ip) ? w.ip : null);
        const link = typeof w.link === 'string' && /^[a-z-]{1,24}$/.test(w.link) ? w.link : '';
        const uplink = typeof s.state === 'string' && /^[a-z-]{1,24}$/.test(s.state) ? s.state : 'down';
        return {
            supported: true, shared: true, ssid, saved: saved.length > 0,
            joining: ['connecting', 'connected', 'scanning'].indexOf(link) >= 0,
            connected: uplink === 'online',
            error: String(w.error || s.error || this.error || '').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 256),
            link, uplink, signal, ip, savedList: saved.slice(0, 16)
        };
    }
    capabilities() { return { forget: this.forgetSupported, openNetworks: true, uplinkVersion: this.uplinkVersion }; }
    connect(ssid, password) {
        let psk = profile.validate(ssid, password); password = null;
        return this.serial(() => {
            const message = psk ? { op: 'wifi-connect', ssid, psk } : { op: 'wifi-connect', ssid };
            psk = null;
            return this.send({ op: 'wifi-enable', on: true }).then(() => this.send(message)).then(() => { message.psk = null; this.error = ''; return Object.assign(this.status(), { joining: true }); },
                e => { message.psk = null; throw e; });
        });
    }
    reconnect() {
        return this.serial(() => {
            const s = this.status();
            if (!s.saved || !s.ssid) throw new Error(MSG.noSaved);
            return this.send({ op: 'wifi-enable', on: true }).then(() => this.send({ op: 'wifi-connect', ssid: s.ssid })).then(() => { this.error = ''; return Object.assign(this.status(), { joining: true }); });
        });
    }
    forget(ssid) {
        profile.validateSsid(ssid);
        return this.serial(() => {
            if (!this.forgetSupported) throw new Error(MSG.forgetUnsupported);
            return this.send({ op: 'wifi-forget', ssid }).then(() => this.status(), e => {
                if (/unknown op/i.test(e.message)) { this.forgetSupported = false; throw new Error(MSG.forgetUnsupported); }
                throw e;
            });
        });
    }
    scan() {
        return this.serial(() => this.send({ op: 'wifi-enable', on: true }).then(() => this.send({ op: 'wifi-scan' })).then(() => this.wait(8500))
            .then(() => ({ supported: true, shared: true, networks: networks(this.readState()) })));
    }
    syncLease() {
        try {
            const s = this.readState(), lease = this.readLease();
            const content = s.state === 'online' ? resolver(lease) : null, online = !!content, key = JSON.stringify({ online, content, stamp: lease && lease.updated });
            if (this.lastSync === key) return;
            writeOwned(path.join(this.base, 'resolv.conf'), content || 'nameserver 127.0.0.1\noptions timeout:1 attempts:1\n', 0o644, this.resolverGroup);
            writeOwned(path.join(this.base, '../network-status.json'), JSON.stringify({ connected: online, shared: true, updated: new Date().toISOString() }), 0o640, this.group);
            this.lastSync = key; this.error = '';
        } catch (e) { this.error = MSG.dns; }
    }
    close() { clearInterval(this.timer); }
}
module.exports = UplinkAdapter;
module.exports.networks = networks; module.exports.resolver = resolver; module.exports.request = request;
module.exports.parseVersion = parseVersion; module.exports.versionAtLeast = versionAtLeast;
module.exports.installedUplinkVersion = installedUplinkVersion; module.exports.MSG = MSG; module.exports.FORGET_SINCE = FORGET_SINCE;
