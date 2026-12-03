'use strict';
// Root-side preparation of the mgu-lampa runtime. Fork of
// pllanaio/mgu-browser runtime/setup.js (MIT, see THIRD_PARTY_NOTICES.md):
// identity from src/shared/identity.json instead of literals, the app id,
// UID collision check also against mgu-uplink's per-tool uid drop-ins, the
// 0.9.x migration (setAside) dropped because no older installation exists.
const fs = require('fs'), path = require('path');
const identity = require('./identity');

const UPLINK_UIDS_DIR = '/var/opt/mgu-uplink/uids.d';
const APP_UID_MIN = 12203, APP_UID_MAX = 65535;

// uids.txt line "<uid>=<appId>" written by the OAP manager (oap_12201).
function appUid(text, appId) {
    appId = appId || identity().appId;
    const re = new RegExp('^([0-9]+)=' + identity.escapeRegExp(appId) + '\\s*$');
    const ids = String(text).split('\n').map(l => re.exec(l.trim())).filter(Boolean).map(m => Number(m[1]));
    if (ids.length > 1 || ids.some(id => !Number.isInteger(id) || id < APP_UID_MIN || id > APP_UID_MAX)) throw Error('Invalid or duplicate Lampa app identity');
    return ids.length ? ids[0] : null;
}

// An /etc/passwd account other than our own tool account that uses our UID.
function passwdConflict(text, uid, ownName) {
    const rows = String(text).split('\n').filter(Boolean).map(l => l.split(':'));
    const hit = rows.filter(p => p.length >= 3 && /^[0-9]+$/.test(p[2]) && Number(p[2]) === uid && p[0] !== ownName);
    return hit.length ? hit[0][0] : null;
}

// Numeric uids in one mgu-uplink uids.d drop-in ("#" comments, any whitespace).
function uplinkUids(text) {
    const out = [];
    String(text).split('\n').forEach(line => {
        line.split('#')[0].split(/[\s,]+/).forEach(token => { if (/^[0-9]{1,10}$/.test(token)) out.push(Number(token)); });
    });
    return out;
}

// Name of another Store component that registered our UID with mgu-uplink.
function uplinkConflict(files, uid, ownName) {
    for (const name of Object.keys(files).sort()) {
        if (name === ownName) continue;
        if (uplinkUids(files[name]).indexOf(uid) >= 0) return name;
    }
    return null;
}

function directory(name, mode, owner) {
    try { fs.mkdirSync(name, mode); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const st = fs.lstatSync(name);
    if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== owner || (st.mode & 0o022)) throw Error('Unsafe runtime directory: ' + name);
}
function readOwned(name, owners, max, trustedGroup) {
    const fd = fs.openSync(name, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
        const s = fs.fstatSync(fd), forbidden = trustedGroup !== undefined && s.gid === trustedGroup ? 0o002 : 0o022;
        if (!s.isFile() || s.nlink !== 1 || owners.indexOf(s.uid) < 0 || (s.mode & forbidden) || s.size > max) throw Error('Unsafe runtime input');
        return fs.readFileSync(fd, 'utf8');
    } finally { fs.closeSync(fd); }
}
function writeRoot(name, text, mode, gid) {
    const fd = fs.openSync(name, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, mode);
    try {
        const s = fs.fstatSync(fd);
        if (!s.isFile() || s.uid !== 0 || s.nlink !== 1) throw Error('Unsafe runtime output');
        fs.ftruncateSync(fd, 0); fs.writeSync(fd, text); fs.fchownSync(fd, 0, gid || 0); fs.fchmodSync(fd, mode);
    } finally { fs.closeSync(fd); }
}
function audioIdentity(groupText, io) {
    io = io || fs;
    const groups = String(groupText).split('\n').map(l => l.split(':')).filter(g => g[0] === 'mgu_alsa');
    if (groups.length !== 1) return null;
    const gid = Number(groups[0][2]);
    if (!Number.isInteger(gid) || gid <= 0 || gid > 65535) return null;
    const paths = ['/usr/lib/alsa-lib/libasound_module_pcm_smartx.so', '/usr/lib64/alsa-lib/libasound_module_pcm_smartx.so', '/usr/lib/x86_64-linux-gnu/alsa-lib/libasound_module_pcm_smartx.so'];
    for (const file of paths) {
        try { const st = io.lstatSync(file); if (st.isFile() && !st.isSymbolicLink() && st.uid === 0 && !(st.mode & 0o022)) return { gid }; } catch (e) { /* next candidate */ }
    }
    return null;
}
// Root-owned, non-writable drop-ins only; unreadable/unsafe ones are ignored
// (only root can write that folder, so they cannot hide a conflict from us).
function readUplinkDropIns(dir) {
    const files = {};
    let names;
    try { names = fs.readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return files; throw e; }
    for (const name of names) {
        if (!/^[A-Za-z0-9._-]{1,64}$/.test(name)) continue;
        try { files[name] = readOwned(path.join(dir, name), [0], 65536); } catch (e) { /* not a regular root file */ }
    }
    return files;
}
function checkUid(id) {
    const passwd = readOwned('/etc/passwd', [0], 262144);
    const account = passwdConflict(passwd, id.serviceUid, id.toolId);
    if (account) throw Error('Runtime UID ' + id.serviceUid + ' is occupied by the system account ' + account);
    const other = uplinkConflict(readUplinkDropIns(UPLINK_UIDS_DIR), id.serviceUid, id.toolId);
    if (other) throw Error('Runtime UID ' + id.serviceUid + ' is already registered with mgu-uplink by ' + other);
}
function engineRe(prefix) { return new RegExp('^' + identity.escapeRegExp(prefix) + '[0-9]+\\.[0-9]+\\.[0-9]+/engine$'); }

function prepare() {
    if (process.getuid() !== 0) throw Error('Root setup required');
    const id = identity(), UID = id.serviceUid, base = id.root;
    for (const p of ['/var', '/var/opt']) directory(p, 0o755, 0);
    directory(base, 0o755, 0);
    directory(base + '/network', 0o700, 0); directory(base + '/work', 0o755, 0);
    checkUid(id);
    const engineRoot = fs.realpathSync(id.engineCurrent);
    if (!engineRe(id.enginePrefix).test(engineRoot)) throw Error('Unexpected versioned engine path');
    let cursor = '/';
    for (const part of engineRoot.split('/').filter(Boolean)) { cursor = path.join(cursor, part); directory(cursor, 0o755, 0); }
    const sandbox = fs.lstatSync(engineRoot + '/chrome-sandbox');
    if (!sandbox.isFile() || sandbox.uid !== 0 || (sandbox.mode & 0o7777) !== 0o4755) throw Error('Chromium sandbox permissions invalid');
    let application = null;
    try { application = appUid(readOwned(id.uidsTxt, [0, 12201], 262144, 12201), id.appId); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (!application) return { ready: false, serviceUid: UID, engineRoot };
    const data = base + '/data';
    try { fs.mkdirSync(data, 0o750); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const fd = fs.openSync(data, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    try {
        const st = fs.fstatSync(fd);
        if (!st.isDirectory() || [0, UID].indexOf(st.uid) < 0) throw Error('Existing Lampa data belongs to another account');
        fs.fchownSync(fd, UID, application); fs.fchmodSync(fd, 0o750);
    } finally { fs.closeSync(fd); }
    const resolver = base + '/network/resolv.conf';
    if (!fs.existsSync(resolver)) writeRoot(resolver, 'nameserver 127.0.0.1\noptions timeout:1 attempts:1\n', 0o644, 0);
    const network = base + '/network-status.json';
    if (!fs.existsSync(network)) writeRoot(network, JSON.stringify({ connected: false, updated: new Date().toISOString() }), 0o640, application);
    else { readOwned(network, [0], 16384); fs.chownSync(network, 0, application); fs.chmodSync(network, 0o640); }
    let audio = null;
    try { audio = audioIdentity(readOwned('/etc/group', [0], 262144)); } catch (e) { /* audio is optional; browsing stays available */ }
    const result = { ready: true, serviceUid: UID, appUid: application, engineRoot, audio };
    writeRoot(base + '/runtime-identity.json', JSON.stringify(result) + '\n', 0o644, 0);
    return result;
}
module.exports = { appUid, passwdConflict, uplinkUids, uplinkConflict, readUplinkDropIns, checkUid, engineRe, readOwned, writeRoot, audioIdentity, prepare, UPLINK_UIDS_DIR };
