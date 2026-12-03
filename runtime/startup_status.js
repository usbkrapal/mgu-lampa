'use strict';
// Public startup state of the mgu-lampa service (/run/mgu-lampa/status.json).
// Fork of pllanaio/mgu-browser runtime/startup_status.js (MIT): path from
// identity.json, no 0.13.2 ownership migration. The file holds fixed states
// only, never exception text, and its already opened root-owned descriptor is
// kept across the supervisor's UID drop.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const identity = require('./identity');
const STATES = ['preparing', 'setup_failed', 'waiting_for_app', 'starting', 'running', 'backend_launch_failed', 'backend_exited', 'stopped'];
const SIGNALS = ['SIGTERM', 'SIGINT', 'SIGKILL', 'SIGABRT', 'SIGSEGV', 'SIGBUS', 'SIGILL', 'SIGFPE', 'SIGHUP'];

// Pure: the record written for a state (exported for tests).
function record(state, version, extra, now, pid) {
    if (STATES.indexOf(state) < 0) throw Error('Invalid startup status');
    const r = { state, version: /^\d+\.\d+\.\d+$/.test(version || '') ? version : '', at: new Date(now === undefined ? Date.now() : now).toISOString(), pid: pid === undefined ? process.pid : pid };
    extra = extra || {};
    if (Number.isInteger(extra.appUid) && extra.appUid >= 12203 && extra.appUid <= 65535) r.appUid = extra.appUid;
    if (Number.isInteger(extra.code) && extra.code >= 0 && extra.code <= 255) r.code = extra.code;
    if (SIGNALS.indexOf(extra.signal) >= 0) r.signal = extra.signal;
    if (Number.isInteger(extra.afterSeconds) && extra.afterSeconds >= 0 && extra.afterSeconds <= 2147483647) r.afterSeconds = extra.afterSeconds;
    return r;
}

function open(version) {
    if (process.getuid() !== 0) throw Error('Root startup status setup required');
    const FILE = identity().statusFile, DIRECTORY = path.dirname(FILE), PARENT = path.dirname(DIRECTORY);
    const parent = fs.lstatSync(PARENT);
    if (!parent.isDirectory() || parent.isSymbolicLink() || parent.uid !== 0 || (parent.mode & 0o022)) throw Error('Unsafe startup status parent');
    try { fs.mkdirSync(DIRECTORY, 0o755); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const directory = fs.openSync(DIRECTORY, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    try {
        const s = fs.fstatSync(directory);
        if (!s.isDirectory() || s.uid !== 0) throw Error('Unsafe startup status directory');
        fs.fchmodSync(directory, 0o755);
    } finally { fs.closeSync(directory); }
    // Removing an entry never follows a planted link; creating exclusively
    // afterwards avoids every predictable temporary-file write.
    try {
        const previous = fs.lstatSync(FILE);
        if (previous.isDirectory() && !previous.isSymbolicLink()) fs.renameSync(FILE, FILE + '.legacy-' + crypto.randomBytes(12).toString('hex'));
        else fs.unlinkSync(FILE);
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const fd = fs.openSync(FILE, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o644);
    try { fs.fchownSync(fd, 0, 0); fs.fchmodSync(fd, 0o644); } catch (e) { fs.closeSync(fd); throw e; }
    let closed = false, last = null;
    function write(state, extra) {
        if (closed) throw Error('Invalid startup status');
        const r = record(state, version, extra);
        const text = JSON.stringify(r) + '\n';
        fs.writeSync(fd, text, 0, 'utf8'); fs.ftruncateSync(fd, Buffer.byteLength(text)); last = r;
    }
    const heartbeat = setInterval(() => { if (last) { try { write(last.state, last); } catch (e) { /* reported on the next state change */ } } }, 30000);
    heartbeat.unref();
    return { write, close() { if (!closed) { closed = true; clearInterval(heartbeat); fs.closeSync(fd); } } };
}
module.exports = { open, record, STATES };
