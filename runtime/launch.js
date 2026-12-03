'use strict';
// Root supervisor of the Lampa backend (mgu-lampa-backend.service). Fork of
// pllanaio/mgu-browser runtime/launch.js (MIT): identity-driven paths, the
// phone-remote firewall keeper and 0.9.x cleanup removed. It prepares the
// runtime folders, starts the privilege-dropping launcher, drops its own
// privileges and reports every state to /run/mgu-lampa/status.json.
const cp = require('child_process'), fs = require('fs');
const identity = require('./identity');
if (process.getuid() !== 0) throw Error('Root service launcher required');
const setup = require('./setup');
const ID = identity(), LAUNCHER = ID.root + '/current/lampa-backend-launch';
let child = null, stopping = false, timer = null, version = '';
try { version = JSON.parse(fs.readFileSync(__dirname + '/../build-provenance.json', 'utf8')).version || ''; } catch (e) { /* development tree */ }
const startup = require('./startup_status').open(version);
function status(state, extra) {
    try { startup.write(state, extra); } catch (e) { console.error('Lampa startup status unavailable'); }
    console.log('Lampa backend: ' + state);
}
function start() {
    if (stopping) return;
    status('preparing');
    let ident;
    try { ident = setup.prepare(); } catch (e) { status('setup_failed'); console.error(e.message); timer = setTimeout(start, 15000); return; }
    if (!ident.ready) { status('waiting_for_app'); timer = setTimeout(start, 5000); return; }
    const args = ['--uid', String(ident.serviceUid), '--app-uid', String(ident.appUid)];
    if (ident.audio) args.push('--audio-gid', String(ident.audio.gid));
    status('starting', { appUid: ident.appUid });
    const started = Date.now();
    // Only fixed, validated values go into the environment of the root launcher.
    const env = { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', LANG: 'C.UTF-8', MGU_BROWSER_ENGINE_ROOT: ident.engineRoot, MGU_BROWSER_STATUS_FD: '3' };
    try { child = cp.spawn(LAUNCHER, args, { stdio: ['ignore', 'inherit', 'inherit', 'pipe'], env: env }); } catch (e) { status('backend_launch_failed'); console.error(e.message); process.exit(1); return; }
    let ready = '', finished = false;
    child.stdio[3].on('data', data => {
        if (finished || stopping) return;
        ready += data.toString('ascii');
        if (ready.length > 64) { finished = true; return; }
        if (ready.indexOf('\n') < 0) return;
        finished = true;
        if (ready === 'MGU_BROWSER_BACKEND_READY\n') status('running', { appUid: ident.appUid });
    });
    child.stdio[3].on('error', () => {});
    // The supervising Node process does not retain root privileges either.
    process.setgroups([ident.appUid]); process.setgid(ident.serviceUid); process.setuid(ident.serviceUid);
    child.on('error', e => { finished = true; status('backend_launch_failed'); console.error(e.message); process.exit(1); });
    // systemd (Restart=always) starts the service again after the backend ends.
    child.on('exit', (code, signal) => { finished = true; if (!stopping) status('backend_exited', { code, signal, afterSeconds: Math.round((Date.now() - started) / 1000) }); process.exit(stopping ? 0 : (signal ? 1 : code || 1)); });
}
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { stopping = true; clearTimeout(timer); status('stopped'); if (child) child.kill(sig); else process.exit(0); });
process.on('exit', () => startup.close());
start();
