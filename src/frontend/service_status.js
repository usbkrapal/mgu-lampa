'use strict';
// service_status.js - what the mgu-lampa runtime says about itself, from the status file its
// supervisor writes (/run/mgu-lampa/status.json, runtime/startup_status.js). Read only.
// Fork of mgu-browser src/browser_service_status.js (MIT, Copyright (c) 2026 Leon Pllana and
// contributors; see THIRD_PARTY_NOTICES.md): path from identity.json, MGU_LAMPA_STATUS in the
// emulator, a structured result for status_model.js and short English texts for the log.
//
//   read({io, file, env, now}) -> null (no status file: not installed or not rebooted yet)
//                               | {state, version, at, pid, appUid?, code?, signal?, error?, stale?}
//   explain(io)                -> one English line for logs and request errors ('' when running)
// state is one of runtime/startup_status.js STATES. A record older than 90 s (the supervisor
// rewrites it every 30 s) is reported as {state:'starting', stale:true, previous}. The file
// carries no error text; `error` is derived here (exit code / signal, engine missing).

const fs = require('fs');

let identity;
try { identity = require('./identity.json'); } catch (e) { identity = require('../shared/identity.json'); }

const STATES = ['preparing', 'setup_failed', 'waiting_for_app', 'starting', 'running', 'backend_launch_failed', 'backend_exited', 'stopped'];
const SIGNALS = ['SIGTERM', 'SIGINT', 'SIGKILL', 'SIGABRT', 'SIGSEGV', 'SIGBUS', 'SIGILL', 'SIGFPE', 'SIGHUP'];
const STALE_MS = 90000;

function file(env) {
    env = env || process.env;
    return env.MGU_EMULATOR_MODE === '1' && env.MGU_LAMPA_STATUS ? env.MGU_LAMPA_STATUS : identity.statusFile;
}

function read(opts) {
    opts = opts || {};
    const io = opts.io || fs, env = opts.env || process.env, now = typeof opts.now === 'number' ? opts.now : Date.now();
    let s = null;
    try {
        const text = io.readFileSync(opts.file || file(env), 'utf8');
        if (text.length < 4096) s = JSON.parse(text);
    } catch (e) { s = null; }
    if (!s || typeof s !== 'object' || STATES.indexOf(s.state) < 0) return null;
    const out = { state: s.state, version: typeof s.version === 'string' ? s.version.slice(0, 20) : '', at: String(s.at || ''), pid: Number.isInteger(s.pid) ? s.pid : null };
    if (Number.isInteger(s.appUid)) out.appUid = s.appUid;
    if (Number.isInteger(s.code) && s.code >= 0 && s.code <= 255) out.code = s.code;
    if (SIGNALS.indexOf(s.signal) >= 0) out.signal = s.signal;
    if (out.state === 'backend_exited') out.error = 'backend exited (' + (out.signal || (out.code !== undefined ? 'code ' + out.code : 'unknown')) + ')';
    if (out.state === 'backend_launch_failed') out.error = 'backend launcher failed';
    if (out.state === 'setup_failed') {
        let engine = true;
        try { io.statSync(identity.engineCurrent); } catch (e) { engine = e.code === 'EACCES'; }
        out.error = engine ? 'runtime setup failed' : 'browser engine missing: ' + identity.engineCurrent;
    }
    // In the emulator the fake backend writes the file once; on the car the supervisor refreshes it.
    const at = Date.parse(out.at), age = now - at;
    if (env.MGU_EMULATOR_MODE !== '1' && (!isFinite(at) || age > STALE_MS || age < -30000))
        return { state: 'starting', stale: true, previous: out.state, version: out.version, at: out.at, pid: out.pid };
    return out;
}

function explain(io) {
    const s = read({ io: io });
    if (!s) return 'mgu-lampa service not installed or head unit not restarted yet';
    if (s.stale) return 'mgu-lampa status is stale (' + s.previous + ')';
    switch (s.state) {
        case 'preparing': return 'mgu-lampa service is preparing';
        case 'setup_failed': return 'mgu-lampa setup failed: ' + s.error;
        case 'waiting_for_app': return 'mgu-lampa waits for the app registration: restart the head unit';
        case 'starting': return 'mgu-lampa service is starting';
        case 'backend_launch_failed': return 'mgu-lampa backend could not be started';
        case 'backend_exited': return 'mgu-lampa ' + s.error + ', restarting';
        case 'stopped': return 'mgu-lampa service is stopped: restart the head unit';
        case 'running': return '';
    }
    return '';
}

module.exports = { read: read, explain: explain, file: file, STATES: STATES, STATUS: identity.statusFile };
