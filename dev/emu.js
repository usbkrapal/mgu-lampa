#!/usr/bin/env node
'use strict';
// Laptop emulator for the Lampa app (ARCHITECTURE §8). Never connects to a car.
//
//   python3 tools/fetch_kit.py          once: pinned, verified kit in .kit/
//   node dev/emu.js [--fake] [--port 8077] [--no-open]
//   node dev/emu.js --stage-only [--dev-dir DIR]    (prepare .dev/ and exit)
//
// It stages an isolated workspace .dev/ (or --dev-dir):
//   kit/        copy of .kit/kit, with three development-only patches:
//               - the kit shutdown handler (same exact patch as tools/kit_shutdown.py);
//               - emu.js touch routing: an app's explicit touch claim wins over the
//                 HMI back column (ported from pllanaio/mgu-browser dev/prepare.py, MIT);
//               - emu.js controller: Enter held >= 800 ms turns the push from pb 1 into
//                 pb 2 (DREHGEBER_LANG_GEDRUECKT), so long press works like on the car;
//               - build.py copies the app's identity.json next to the modules
//                 (tools/build_store.py does the same after the kit build);
//   kit/runtime/fonts/  + assets/ui-fonts (Ubuntu, Cyrillic);
//   oap-sdk/    dev/oap-sdk-stub (no BMW code; the emulator never loads the SDK);
//   apps/<id>/  apps/<id>/{app.json,icon.png,*.js} + flat src/shared/*.js,
//               src/shared/identity.json, src/frontend/*.js (re-synced every 600 ms;
//               the kit emulator rebuilds and restarts the app on a change).
// Then it runs `node .dev/kit/tools/emu.js <id> --port 8077` (cwd .dev) with
//   MGU_EMULATOR_MODE=1, MGU_LAMPA_SOCKET, MGU_LAMPA_STATUS, MGU_EMULATOR_LOCALE=ru-RU
// and, with --fake, dev/fake_backend.js on the same socket (FAKE_* variables pass through).
// Keys in the page: mouse = touch, wheel or [ ] = knob, Enter = press (hold = long press),
// arrows = tilt, Backspace = HMI back, H = HMI home.
const fs = require('fs'), path = require('path'), cp = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const identity = require('../src/shared/identity.json');

function parseArgs(argv) {
    const o = { fake: false, port: 8077, open: true, stageOnly: false, devDir: path.join(ROOT, '.dev'), app: identity.appId, kitDir: path.join(ROOT, '.kit') };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--fake') o.fake = true;
        else if (a === '--no-open') o.open = false;
        else if (a === '--stage-only') o.stageOnly = true;
        else if (a === '--port') o.port = Number(argv[++i]);
        else if (a === '--dev-dir') o.devDir = path.resolve(argv[++i]);
        else if (a === '--kit-dir') o.kitDir = path.resolve(argv[++i]);
        else if (a === '--app') o.app = String(argv[++i]);
        else throw new Error('unknown option ' + a + '\nusage: node dev/emu.js [--fake] [--port N] [--no-open] [--stage-only] [--dev-dir DIR] [--kit-dir DIR]');
    }
    if (!Number.isInteger(o.port) || o.port < 1024 || o.port > 65535) throw new Error('invalid --port');
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(o.app)) throw new Error('invalid --app');
    return o;
}

/* ---------------- small fs helpers (Node 8: no recursive mkdir/rm) ---------------- */
function mkdirp(dir) {
    if (fs.existsSync(dir)) return;
    mkdirp(path.dirname(dir));
    try { fs.mkdirSync(dir, 0o755); } catch (e) { if (e.code !== 'EEXIST') throw e; }
}
function rmrf(target) {
    let st;
    try { st = fs.lstatSync(target); } catch (e) { return; }
    if (st.isDirectory()) { fs.readdirSync(target).forEach(n => rmrf(path.join(target, n))); fs.rmdirSync(target); }
    else fs.unlinkSync(target);
}
function copyTree(src, dst) {
    mkdirp(dst);
    for (const name of fs.readdirSync(src)) {
        const s = path.join(src, name), d = path.join(dst, name), st = fs.lstatSync(s);
        if (st.isSymbolicLink()) throw new Error('symlink in kit tree: ' + s);
        if (st.isDirectory()) copyTree(s, d);
        else if (st.isFile()) fs.writeFileSync(d, fs.readFileSync(s));
    }
}
// Writes only when the bytes differ (the kit emulator watches these folders);
// a dot-prefixed temporary name is ignored by its watcher.
function syncFile(source, target) {
    const body = fs.readFileSync(source);
    if (fs.existsSync(target) && fs.readFileSync(target).equals(body)) return false;
    const temp = path.join(path.dirname(target), '.' + path.basename(target) + '.partial');
    fs.writeFileSync(temp, body);
    fs.renameSync(temp, target);
    return true;
}

/* ---------------- kit staging and patches ---------------- */
function pinnedCommit() {
    const m = /^KIT_COMMIT = '([0-9a-f]{40})'$/m.exec(fs.readFileSync(path.join(ROOT, 'tools', 'fetch_kit.py'), 'utf8'));
    if (!m) throw new Error('tools/fetch_kit.py: KIT_COMMIT not found');
    return m[1];
}
function shutdownPatch() {
    const py = fs.readFileSync(path.join(ROOT, 'tools', 'kit_shutdown.py'), 'utf8');
    const get = name => {
        const m = new RegExp('^' + name + ' = "(.*)"$', 'm').exec(py);
        if (!m) throw new Error('tools/kit_shutdown.py: ' + name + ' not found');
        return m[1];
    };
    return { file: 'runtime/mgu.js', original: get('ORIGINAL'), patched: get('PATCHED'), what: 'kit shutdown handler' };
}
const DEV_PATCHES = [
    {
        file: 'tools/emu.js', what: 'touch claim before the HMI back column (B/dev/prepare.py)',
        original: 'const col = x < BACK_COL.w && y < BACK_COL.h;',
        patched: 'const col = !mine && x < BACK_COL.w && y < BACK_COL.h;'
    },
    {
        file: 'tools/emu.js', what: 'long press: Enter held >= 800 ms -> pb 2',
        original: '    if (m.press !== undefined) Ccu.pb = m.press ? 1 : 0;',
        patched: '    if (m.press !== undefined) { if (!m.press) { clearTimeout(Ccu.hold); Ccu.pb = 0; } else if (!Ccu.pb) { Ccu.pb = 1; ' +
            'Ccu.hold = setTimeout(() => { if (Ccu.pb === 1) { Ccu.pb = 2; ccuSend(); } }, 800); } }   // mgu-lampa dev: long press'
    },
    {
        file: 'tools/build.py', what: 'copy identity.json with the app modules',
        original: "        if f.endswith('.js'):",
        patched: "        if f.endswith('.js') or f == 'identity.json':  # mgu-lampa dev: identity.json"
    }
];
function count(text, needle) { let n = 0, at = 0; for (;;) { at = text.indexOf(needle, at); if (at < 0) return n; n++; at += needle.length; } }
function applyPatch(kit, p) {
    const file = path.join(kit, p.file), text = fs.readFileSync(file, 'utf8');
    const o = count(text, p.original), d = count(text, p.patched);
    if (o === 0 && d === 1) return false;
    if (o !== 1 || d !== 0) throw new Error('unexpected ' + p.file + ' for patch "' + p.what + '"; refusing to patch');
    fs.writeFileSync(file, text.replace(p.original, p.patched));
    return true;
}

function stageKit(o) {
    const commit = pinnedCommit(), marker = path.join(o.kitDir, 'KIT_COMMIT');
    if (!fs.existsSync(marker) || fs.readFileSync(marker, 'utf8').trim() !== commit || !fs.existsSync(path.join(o.kitDir, 'kit', 'tools', 'emu.js')))
        throw new Error('no verified kit in ' + o.kitDir + ': run  python3 tools/fetch_kit.py');
    const kit = path.join(o.devDir, 'kit'), devMarker = path.join(o.devDir, 'KIT_COMMIT');
    if (!fs.existsSync(devMarker) || fs.readFileSync(devMarker, 'utf8').trim() !== commit || !fs.existsSync(kit)) {
        rmrf(kit);
        copyTree(path.join(o.kitDir, 'kit'), kit);
        fs.writeFileSync(path.join(o.devDir, 'LICENSE.idrive7-apps'), fs.readFileSync(path.join(o.kitDir, 'LICENSE')));
        fs.writeFileSync(devMarker, commit + '\n');
    }
    [shutdownPatch()].concat(DEV_PATCHES).forEach(p => applyPatch(kit, p));
    return kit;
}

function stageFonts(o) {
    const fonts = path.join(ROOT, 'assets', 'ui-fonts'), target = path.join(o.devDir, 'kit', 'runtime', 'fonts');
    let changed = false;
    for (const name of ['label.json', 'bold.json', 'light.json', 'LICENSE.txt', 'COPYRIGHT.txt'])
        if (syncFile(path.join(fonts, name), path.join(target, name.endsWith('.txt') ? 'UFL-' + name : name))) changed = true;
    return changed;
}

function stageSdk(o) {
    const sdk = path.join(o.devDir, 'oap-sdk');
    mkdirp(sdk);
    for (const name of ['index.js', 'package.json']) syncFile(path.join(ROOT, 'dev', 'oap-sdk-stub', name), path.join(sdk, name));
}

// { name in the app folder: source path }, the same flat layout tools/build_store.py builds.
function appSources(appId) {
    const map = {}, add = (file, name) => {
        name = name || path.basename(file);
        if (map[name]) throw new Error('module name collision: ' + name + ' (' + path.relative(ROOT, map[name]) + ', ' + path.relative(ROOT, file) + ')');
        map[name] = file;
    };
    const appDir = path.join(ROOT, 'apps', appId), list = (dir, re) => fs.readdirSync(dir).filter(n => re.test(n)).sort().map(n => path.join(dir, n));
    for (const name of ['app.json', 'main.js']) if (!fs.existsSync(path.join(appDir, name))) throw new Error('missing apps/' + appId + '/' + name);
    add(path.join(appDir, 'app.json'));
    if (fs.existsSync(path.join(appDir, 'icon.png'))) add(path.join(appDir, 'icon.png'));
    list(appDir, /\.js$/).forEach(f => add(f));
    list(path.join(ROOT, 'src', 'shared'), /\.js$/).forEach(f => add(f));
    add(path.join(ROOT, 'src', 'shared', 'identity.json'));
    list(path.join(ROOT, 'src', 'frontend'), /\.js$/).forEach(f => add(f));
    return map;
}

function stageApp(o) {
    const target = path.join(o.devDir, 'apps', o.app), map = appSources(o.app);
    mkdirp(target);
    let changed = false;
    for (const name of Object.keys(map)) if (syncFile(map[name], path.join(target, name))) changed = true;
    for (const name of fs.readdirSync(target)) {
        if (!map[name] && !/^\./.test(name)) { rmrf(path.join(target, name)); changed = true; }
    }
    return changed;
}

function stage(o) {
    mkdirp(o.devDir);
    const kit = stageKit(o);
    stageFonts(o); stageSdk(o); stageApp(o);
    // The app runs only in its own folder: drop other staged apps.
    for (const name of fs.readdirSync(path.join(o.devDir, 'apps'))) if (name !== o.app) rmrf(path.join(o.devDir, 'apps', name));
    return kit;
}

/* ---------------- run ---------------- */
function main() {
    const o = parseArgs(process.argv.slice(2));
    const fake = require('./fake_backend');
    const kit = stage(o);
    if (o.stageOnly) { console.log('staged ' + o.devDir + ' (app ' + o.app + ')'); return; }
    const paths = fake.defaultPaths(process.env);
    const env = Object.assign({}, process.env, {
        MGU_EMULATOR_MODE: '1', MGU_LAMPA_SOCKET: paths.socket, MGU_LAMPA_STATUS: paths.status,
        MGU_EMULATOR_LOCALE: process.env.MGU_EMULATOR_LOCALE || 'ru-RU'
    });
    const stamp = () => new Date().toTimeString().slice(0, 8);
    const pipe = (label, stream) => {
        let rest = '';
        stream.on('data', d => { const lines = (rest + d).split('\n'); rest = lines.pop(); lines.forEach(l => console.log('[' + stamp() + '] ' + label + ': ' + l)); });
    };
    const children = [];
    let stopping = false;
    function spawn(label, args, cwd) {
        const ch = cp.spawn(process.execPath, args, { cwd: cwd, env: env, stdio: ['ignore', 'pipe', 'pipe'] });
        pipe(label, ch.stdout); pipe(label, ch.stderr);
        ch.on('exit', (code, signal) => { console.log('[' + stamp() + '] ' + label + ' exited (' + (signal || code) + ')'); if (!stopping) shutdown(); });
        children.push(ch);
        return ch;
    }
    if (o.fake) spawn('fake', [path.join(__dirname, 'fake_backend.js')], ROOT);
    spawn('emu', [path.join(kit, 'tools', 'emu.js'), o.app, '--port', String(o.port)], o.devDir);
    const timer = setInterval(() => {
        try { stageFonts(o); stageApp(o); } catch (e) { console.log('[' + stamp() + '] sync: ' + e.message); }
    }, 600);
    const url = 'http://localhost:' + o.port + '/?panel=bottom';
    const tcp = process.env.MGU_LAMPA_TCP;
    console.log('Lampa emulator: ' + url + '\n  backend ' + (tcp && !o.fake ? 'tcp ' + tcp + ' (dev/linux_backend.js in Docker)' : 'socket ' + paths.socket + (o.fake ? ' (fake backend)' : ' (start one: npm run fake)')));
    if (o.open) setTimeout(() => {
        const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? null : 'xdg-open';
        if (opener) cp.spawn(opener, [url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
    }, 1500);
    function shutdown() {
        if (stopping) return;
        stopping = true; clearInterval(timer);
        children.forEach(ch => { if (ch.exitCode === null && ch.signalCode === null) ch.kill('SIGTERM'); });
        setTimeout(() => process.exit(0), 3000).unref();
        Promise.all(children.map(ch => ch.exitCode !== null || ch.signalCode !== null ? null : new Promise(r => ch.once('exit', r)))).then(() => process.exit(0));
    }
    process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
}

module.exports = { parseArgs: parseArgs, stage: stage, appSources: appSources, DEV_PATCHES: DEV_PATCHES, shutdownPatch: shutdownPatch, applyPatch: applyPatch };

if (require.main === module) {
    try { main(); } catch (e) { console.error('emu: ' + e.message); process.exit(1); }
}
