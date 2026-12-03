'use strict';
// release/build.py (runtime tool) with prebuilt fake native helpers:
// component.json per ARCHITECTURE 7.4, payload, modes, deterministic tgz;
// publish.py refuses such a build; units and native/paths.h follow identity.json.
const assert = require('assert'), fs = require('fs'), path = require('path'), cp = require('child_process'), crypto = require('crypto'), zlib = require('zlib');
const { describe, it, before, after } = require('./run');
const { mkdtemp, rmrf } = require('./lib/runtime_tmp');

const ROOT = path.resolve(__dirname, '..');
const ID = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/shared/identity.json'), 'utf8'));
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const NATIVE = ['lampa-backend-launch', 'lampa-browser-launch', 'lampa-audio-bridge', 'backend/peer_uid.node', 'backend/jpeg_frame.node',
    'backend/codec/libjpeg.so.62', 'backend/codec/COPYRIGHT.libjpeg-turbo', 'LICENSE.musl'];

function sha(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function python() {
    const r = cp.spawnSync('python3', ['--version'], { encoding: 'utf8' });
    return !r.error && r.status === 0;
}
// Minimal ustar reader (regular files only).
function untar(buf) {
    const out = [];
    for (let off = 0; off + 512 <= buf.length;) {
        const h = buf.slice(off, off + 512);
        if (h.every(b => b === 0)) break;
        const str = (a, b) => h.slice(a, b).toString('utf8').replace(/\0[\s\S]*$/, '');
        const oct = (a, b) => parseInt(str(a, b).trim() || '0', 8);
        const prefix = str(345, 500), name = (prefix ? prefix + '/' : '') + str(0, 100);
        const size = oct(124, 136);
        out.push({ name, mode: oct(100, 108), uid: oct(108, 116), gid: oct(116, 124), mtime: oct(136, 148), type: str(156, 157) || '0', data: buf.slice(off + 512, off + 512 + size) });
        off += 512 + Math.ceil(size / 512) * 512;
    }
    return out;
}
function build(out, nat) {
    const r = cp.spawnSync('python3', [path.join(ROOT, 'release/build.py'), '--out', out, '--native-from', nat], { encoding: 'utf8', cwd: ROOT });
    if (r.status !== 0) throw new Error('build.py failed: ' + r.stderr + r.stdout);
    return path.join(out, ID.toolId + '@' + VERSION + '.tgz');
}

describe('release/build.py runtime tool', function () {
    let dir, tgz1, tgz2, entries, component, byName;
    before(function (done) {
        if (!python()) return done.skip('python3 not available');
        if (process.getuid && process.getuid() === 0) return done.skip('build.py refuses root');
        done.timeout(60000);
        dir = mkdtemp('lrel-');
        try {
            const nat = path.join(dir, 'native');
            for (const name of NATIVE) {
                const file = path.join(nat, name);
                let d = path.dirname(file); const stack = [];
                while (!fs.existsSync(d)) { stack.unshift(d); d = path.dirname(d); }
                stack.forEach(x => fs.mkdirSync(x));
                fs.writeFileSync(file, 'fake ' + name + '\n');
            }
            tgz1 = build(path.join(dir, 'out1'), nat);
            tgz2 = build(path.join(dir, 'out2'), nat);
            entries = untar(zlib.gunzipSync(fs.readFileSync(tgz1)));
            byName = {};
            entries.forEach(e => { byName[e.name] = e; });
            component = JSON.parse(byName['component.json'].data.toString('utf8'));
            done();
        } catch (e) { done(e); }
    });
    after(() => { if (dir) rmrf(dir); });

    it('is deterministic (two builds, same sha256)', () => {
        assert.strictEqual(sha(fs.readFileSync(tgz1)), sha(fs.readFileSync(tgz2)));
        const gz = fs.readFileSync(tgz1);
        assert.strictEqual(gz.readUInt32LE(4), 0, 'gzip mtime 0');
    });
    it('archive entries are sorted regular files, uid/gid/mtime 0, modes 0644/0755', () => {
        const names = entries.map(e => e.name);
        assert.deepStrictEqual(names, names.slice().sort());
        for (const e of entries) {
            assert.strictEqual(e.type, '0', e.name);
            assert.strictEqual(e.uid, 0); assert.strictEqual(e.gid, 0); assert.strictEqual(e.mtime, 0);
            const exec = ['files/lampa-backend-launch', 'files/lampa-browser-launch', 'files/lampa-audio-bridge', 'files/check.sh'].indexOf(e.name) >= 0;
            assert.strictEqual(e.mode, exec ? 0o755 : 0o644, e.name);
        }
    });
    it('component.json matches ARCHITECTURE 7.4 with the identity of identity.json', () => {
        const meta = Object.assign({}, component); delete meta.files;
        assert.deepStrictEqual(meta, {
            id: ID.toolId, kind: 'tool', version: VERSION,
            title: 'Lampa — сервис (Chromium + Wi-Fi)', mguHmi: ['ID7'],
            internet: true, uids: [ID.serviceUid],
            requires: { 'mgu-browser-engine': '0.1.0', 'mgu-uplink': '0.7.3', 'mgu-deploy': '0.7.17' },
            units: [{ name: 'mgu-lampa-backend.service' }, { name: 'mgu-lampa-wifi.service' }],
            enable: [{ unit: 'mgu-lampa-backend.service', target: 'multi-user.target' }, { unit: 'mgu-lampa-wifi.service', target: 'multi-user.target' }],
            recmgr: ['mgu-lampa-backend', 'mgu-lampa-wifi'],
            crashNames: ['lampa-backend-launch', 'lampa-browser-launch', 'lampa-audio-bridge'],
            restart: ['mgu-lampa-backend.service', 'mgu-lampa-wifi.service'],
            activate: ['node', 'runtime/activate.js'],
            check: ['check.sh'],
            uninstallable: true
        });
    });
    it('files[] lists every payload file with its mode and sha256', () => {
        const payload = entries.filter(e => e.name.indexOf('files/') === 0);
        assert.strictEqual(component.files.length, payload.length);
        for (const row of component.files) {
            const e = byName['files/' + row.path];
            assert.ok(e, row.path);
            assert.strictEqual(row.sha256, sha(e.data), row.path);
            assert.strictEqual(row.mode, '0' + e.mode.toString(8), row.path);
        }
    });
    it('ships the runtime, broker, backend, identity, units and notices', () => {
        const need = ['files/runtime/setup.js', 'files/runtime/launch.js', 'files/runtime/activate.js', 'files/runtime/check.js',
            'files/runtime/startup_status.js', 'files/runtime/identity.js', 'files/network/control.js', 'files/network/uplink_adapter.js',
            'files/network/wifi_profile.js', 'files/backend/server.js', 'files/backend/ipc_protocol.js', 'files/backend/identity.json',
            'files/shared/identity.json', 'files/check.sh', 'files/LICENSE', 'files/THIRD_PARTY_NOTICES.md', 'files/build-provenance.json',
            'units/mgu-lampa-backend.service', 'units/mgu-lampa-wifi.service'].concat(NATIVE.map(n => 'files/' + n));
        for (const name of need) assert.ok(byName[name], name);
        assert.deepStrictEqual(JSON.parse(byName['files/shared/identity.json'].data), ID);
        for (const name of Object.keys(byName)) {
            assert.ok(!/(^|\/)(\.\.|node_modules|oap-sdk)(\/|$)/.test(name), name);
            assert.ok(!/legacy|remote_firewall|wifi_join|apply_lease/.test(name), name);
        }
    });
    it('provenance marks the prebuilt helpers and the identity hash', () => {
        const p = JSON.parse(byName['files/build-provenance.json'].data);
        assert.strictEqual(p.version, VERSION);
        assert.strictEqual(p.engineComponent, '0.1.0');
        assert.strictEqual(p.builtNative.prebuilt, true);
        assert.strictEqual(p.identitySha256, sha(fs.readFileSync(path.join(ROOT, 'src/shared/identity.json'))));
        assert.ok(p.nativeSources['backend_launch.c'] && p.nativeSources['paths.h']);
    });
    it('components.json carries the catalog row of the tool', () => {
        const rows = JSON.parse(fs.readFileSync(path.join(dir, 'out1/components.json'), 'utf8'));
        assert.strictEqual(rows.length, 1);
        assert.strictEqual(rows[0].id, ID.toolId);
        assert.strictEqual(rows[0].author, 'usbkrapal');
        assert.strictEqual(rows[0].artifact.sha256, sha(fs.readFileSync(tgz1)));
        assert.strictEqual(rows[0].artifact.name, ID.toolId + '@' + VERSION + '.tgz');
    });
    it('publish.py prepare refuses a build with prebuilt helpers', () => {
        const r = cp.spawnSync('python3', [path.join(ROOT, 'release/publish.py'), 'prepare', '--out', path.join(dir, 'out1'), '--version', VERSION, '--commit', 'a'.repeat(40)], { encoding: 'utf8', cwd: ROOT });
        assert.notStrictEqual(r.status, 0);
        assert.ok(/--native-sysroot/.test(r.stderr), r.stderr);
    });
    it('refuses a non-empty output folder', () => {
        const r = cp.spawnSync('python3', [path.join(ROOT, 'release/build.py'), '--out', path.join(dir, 'out1'), '--native-from', path.join(dir, 'native')], { encoding: 'utf8', cwd: ROOT });
        assert.notStrictEqual(r.status, 0);
        assert.ok(/must be empty/.test(r.stderr));
    });
});

describe('units and native header follow identity.json', () => {
    it('units start the runtime from <root>/current', () => {
        const backend = fs.readFileSync(path.join(ROOT, 'units/mgu-lampa-backend.service'), 'utf8');
        const wifi = fs.readFileSync(path.join(ROOT, 'units/mgu-lampa-wifi.service'), 'utf8');
        assert.ok(backend.indexOf('ExecStart=/usr/bin/node ' + ID.root + '/current/runtime/launch.js\n') >= 0);
        assert.ok(/^Restart=always$/m.test(backend) && /^UMask=0077$/m.test(backend) && /^After=.*mgu-lampa-wifi\.service/m.test(backend));
        assert.ok(wifi.indexOf('ExecStart=/usr/bin/node ' + ID.root + '/current/network/control.js\n') >= 0);
        assert.ok(new RegExp('^RuntimeDirectory=' + path.basename(path.dirname(ID.wifiSocket)) + '$', 'm').test(wifi));
        assert.ok(/^After=.*mgu-uplink\.service/m.test(wifi) && /^Restart=on-failure$/m.test(wifi) && /^NoNewPrivileges=yes$/m.test(wifi));
        assert.ok(!/NoNewPrivileges/.test(backend), 'the setuid Chromium sandbox needs new privileges');
    });
    it('native/paths.h is the current output of tools/gen_paths.js', () => {
        const gen = require('../tools/gen_paths');
        assert.strictEqual(fs.readFileSync(gen.TARGET, 'utf8'), gen.generate());
        const h = gen.generate();
        assert.ok(h.indexOf('#define LAMPA_UID           ' + ID.serviceUid + 'U') >= 0);
        assert.ok(h.indexOf('"' + ID.root + '/current/backend/server.js"') >= 0);
        assert.ok(h.indexOf('"' + ID.enginePrefix + '"') >= 0);
    });
    it('backend_launch.c takes every path from paths.h; verbatim helpers match native/VENDOR.json', () => {
        const src = fs.readFileSync(path.join(ROOT, 'native/backend_launch.c'), 'utf8');
        assert.ok(/#include "paths\.h"/.test(src));
        assert.ok(!/\/var\/opt\/mgu-|3911/.test(src.replace(/^\/\*[\s\S]*?\*\//, '')));
        const vendor = JSON.parse(fs.readFileSync(path.join(ROOT, 'native/VENDOR.json'), 'utf8'));
        for (const name of Object.keys(vendor.files)) {
            if (vendor.forked[name]) continue;
            assert.strictEqual(sha(fs.readFileSync(path.join(ROOT, 'native', name))), vendor.files[name], name);
        }
    });
    it('check.sh is a POSIX shell script that runs runtime/check.js', () => {
        const text = fs.readFileSync(path.join(ROOT, 'check.sh'), 'utf8');
        assert.ok(/^#!\/bin\/sh\n/.test(text) && /set -eu/.test(text) && /runtime\/check\.js/.test(text));
    });
});
