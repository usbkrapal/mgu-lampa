'use strict';
// lampa_store.js - the app's own settings, <dataDir>/lampa-state.json (ARCHITECTURE §2).
//   const store = new LampaStore(dataDir);  store.load();
//   store.get('zoom'); store.set('zoom', 125); store.update({axis:'horizontal'}); store.data();
//   store.setDriveMode('allow', confirmed) -> {ok, needsConfirm}
// Writes are atomic: <file>.partial (mode 0600, fsync) then rename. The file is at most
// 16 KiB; a missing, unreadable, oversized or corrupt file gives the defaults. Unknown keys
// and invalid values are dropped. Lampa's own data (timecodes, plugins) lives in Chromium's
// localStorage, not here.

const fs = require('fs'), path = require('path');

let identity;
try { identity = require('./identity.json'); } catch (e) { identity = require('../shared/identity.json'); }

const FILE = 'lampa-state.json';
const MAX_BYTES = 16 * 1024;
const SERVERS = [identity.home, identity.mirror];
const DEFAULTS = Object.freeze({
    startMode: 'menu',
    axis: 'auto',
    zoom: 100,
    server: identity.home,
    driveMode: 'pause',
    allowWarned: false
});
const RULES = {
    startMode: v => v === 'menu' || v === 'lampa',
    axis: v => v === 'auto' || v === 'vertical' || v === 'horizontal',
    zoom: v => v === 100 || v === 125,
    server: v => SERVERS.indexOf(v) >= 0,
    driveMode: v => v === 'pause' || v === 'audio' || v === 'allow',
    allowWarned: v => v === true || v === false
};

function valid(key, value) { return Object.prototype.hasOwnProperty.call(RULES, key) && RULES[key](value); }

function sanitize(obj) {
    const out = Object.assign({}, DEFAULTS);
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (const k of Object.keys(RULES)) if (valid(k, obj[k])) out[k] = obj[k];
    }
    // 'allow' needs the one-time warning to have been confirmed
    if (out.driveMode === 'allow' && !out.allowWarned) out.driveMode = DEFAULTS.driveMode;
    return out;
}

class LampaStore {
    constructor(dir, opts) {
        opts = opts || {};
        if (!dir || typeof dir !== 'string') throw new TypeError('LampaStore needs a directory');
        this.dir = dir;
        this.file = path.join(dir, opts.file || FILE);
        this.fs = opts.fs || fs;
        this.log = opts.log || null;
        this.state = Object.assign({}, DEFAULTS);
        this.lastError = null;
    }
    load() {
        let parsed = null;
        try {
            const st = this.fs.statSync(this.file);
            if (!st.isFile() || st.size > MAX_BYTES) throw new Error('bad state file');
            parsed = JSON.parse(this.fs.readFileSync(this.file, 'utf8'));
        } catch (e) {
            if (e && e.code !== 'ENOENT') { this.lastError = e; if (this.log && this.log.warn) this.log.warn('lampa-state: ' + e.message + ', using defaults'); }
        }
        this.state = sanitize(parsed);
        return this.data();
    }
    data() { return Object.assign({}, this.state); }
    get(key) { return this.state[key]; }
    set(key, value) {
        const patch = {};
        patch[key] = value;
        return this.update(patch);
    }
    // Applies the valid keys of patch; returns true when something changed and was saved.
    update(patch) {
        if (!patch || typeof patch !== 'object') return false;
        const next = Object.assign({}, this.state);
        let changed = false;
        for (const k of Object.keys(patch)) {
            if (!valid(k, patch[k])) continue;
            if (next[k] !== patch[k]) { next[k] = patch[k]; changed = true; }
        }
        if (!changed) return false;
        if (next.driveMode === 'allow' && !next.allowWarned) return false;
        this.save(next);
        this.state = next;
        return true;
    }
    // driveMode 'allow' needs the one-time warning: without `confirmed` (and no earlier
    // confirmation) it is not applied and needsConfirm is true.
    setDriveMode(mode, confirmed) {
        if (!valid('driveMode', mode)) return { ok: false, needsConfirm: false };
        if (mode === 'allow' && !this.state.allowWarned) {
            if (!confirmed) return { ok: false, needsConfirm: true };
            return { ok: this.update({ driveMode: 'allow', allowWarned: true }) || this.state.driveMode === 'allow', needsConfirm: false };
        }
        this.update({ driveMode: mode });
        return { ok: this.state.driveMode === mode, needsConfirm: false };
    }
    reset() {
        this.save(Object.assign({}, DEFAULTS));
        this.state = Object.assign({}, DEFAULTS);
    }
    save(state) {
        const body = JSON.stringify(sanitize(state || this.state), null, 1) + '\n';
        if (Buffer.byteLength(body) > MAX_BYTES) throw new Error('lampa-state too large');
        const tmp = this.file + '.partial';
        let fd = null;
        try {
            try { this.fs.unlinkSync(tmp); } catch (e) { /* not there */ }
            fd = this.fs.openSync(tmp, 'wx', 0o600);
            this.fs.writeSync(fd, body);
            try { this.fs.fsyncSync(fd); } catch (e) { /* best effort */ }
            this.fs.closeSync(fd);
            fd = null;
            try { this.fs.chmodSync(tmp, 0o600); } catch (e) { /* umask already 0600 */ }
            this.fs.renameSync(tmp, this.file);
        } catch (e) {
            if (fd !== null) { try { this.fs.closeSync(fd); } catch (x) { /* ignore */ } }
            try { this.fs.unlinkSync(tmp); } catch (x) { /* ignore */ }
            this.lastError = e;
            throw e;
        }
    }
}

LampaStore.DEFAULTS = DEFAULTS;
LampaStore.SERVERS = SERVERS;
LampaStore.MAX_BYTES = MAX_BYTES;
LampaStore.FILE = FILE;
LampaStore.sanitize = sanitize;
module.exports = LampaStore;
