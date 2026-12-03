'use strict';
// tools/build_store.py (ARCHITECTURE §7.3, §9) and the dev/emu.js staging.
// Needs python3 and the pinned kit: MGU_KIT_ARCHIVE=<kit .tar.gz> (verified by
// hash, exactly like the Store build) or a .kit/ tree from tools/fetch_kit.py
// (passed as --kit-dir). Skips otherwise.
const fs = require('fs'), os = require('os'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const cp = require('child_process'), assert = require('assert');
const { describe, it, before, after } = require('./run');

const ROOT = path.resolve(__dirname, '..');
const read = rel => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const identity = read('src/shared/identity.json');
const repo = read('mgu-repo.json');
const APP = identity.appId, APP_DIR = path.join(ROOT, 'apps', APP), VERSION = read('apps/' + APP + '/app.json').version;

function rmrf(target) {
    let st;
    try { st = fs.lstatSync(target); } catch (e) { return; }
    if (st.isDirectory()) { fs.readdirSync(target).forEach(n => rmrf(path.join(target, n))); fs.rmdirSync(target); }
    else fs.unlinkSync(target);
}
function hasPython() { const r = cp.spawnSync('python3', ['--version'], { encoding: 'utf8' }); return r.status === 0; }
function kitArgs() {
    if (process.env.MGU_KIT_ARCHIVE) return fs.existsSync(process.env.MGU_KIT_ARCHIVE) ? [] : null;
    return fs.existsSync(path.join(ROOT, '.kit', 'KIT_COMMIT')) ? ['--kit-dir', path.join(ROOT, '.kit')] : null;
}
function build(out, extra, env) {
    const args = [path.join(ROOT, 'tools', 'build_store.py'), '--app', APP, '--version', VERSION, '--source', 'apps/' + APP, '--release-package']
        .concat(kitArgs() || [], extra || []);
    return cp.spawnSync('python3', args, { cwd: ROOT, encoding: 'utf8', env: Object.assign({}, process.env, { MGU_OUT: out }, env || {}) });
}
// Minimal ustar reader: [{name, size, mode, uid, gid, mtime, type, data}]
function untar(buf) {
    const out = [];
    for (let at = 0; at + 512 <= buf.length;) {
        const h = buf.slice(at, at + 512);
        if (h.every(b => b === 0)) break;
        const str = (o, n) => h.toString('utf8', o, o + n).replace(/\0.*$/, '');
        const num = (o, n) => parseInt(str(o, n).trim() || '0', 8);
        const prefix = str(345, 155), name = (prefix ? prefix + '/' : '') + str(0, 100), size = num(124, 12);
        out.push({ name: name, size: size, mode: num(100, 8), uid: num(108, 8), gid: num(116, 8), mtime: num(136, 12),
            type: str(156, 1) || '0', data: buf.slice(at + 512, at + 512 + size) });
        at += 512 + Math.ceil(size / 512) * 512;
    }
    return out;
}

describe('tools/build_store.py', () => {
    let tmp, artifact, entries, byName;
    before(function () {
        this.timeout(120000);
        if (!hasPython()) return this.skip('python3 missing');
        if (!kitArgs()) return this.skip('no kit: set MGU_KIT_ARCHIVE or run python3 tools/fetch_kit.py');
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mgu-lampa-build-'));
        const r = build(path.join(tmp, 'out1'));
        assert.strictEqual(r.status, 0, 'build failed:\n' + r.stdout + r.stderr);
        artifact = path.join(tmp, 'out1', APP + '@' + VERSION + '.tgz');
        entries = untar(zlib.gunzipSync(fs.readFileSync(artifact)));
        byName = {};
        entries.forEach(e => { byName[e.name] = e; });
    });
    after(() => { if (tmp) rmrf(tmp); });

    it('writes exactly one <id>@<version>.tgz into MGU_OUT', () => {
        assert.deepStrictEqual(fs.readdirSync(path.join(tmp, 'out1')), [APP + '@' + VERSION + '.tgz']);
    });
    it('the tgz is a flat npm package: regular files, sorted, mode 0644, uid/gid/mtime 0', () => {
        const names = entries.map(e => e.name);
        assert.deepStrictEqual(names.slice().sort(), names);
        entries.forEach(e => {
            assert.strictEqual(e.type, '0', e.name);
            assert.strictEqual(e.mode, 0o644, e.name);
            assert.strictEqual(e.uid + e.gid + e.mtime, 0, e.name);
            assert.ok(!/^\/|(^|\/)\.\.(\/|$)/.test(e.name), e.name);
        });
        assert.strictEqual(zlib.gunzipSync(fs.readFileSync(artifact)).length > 0, true);
        assert.strictEqual(fs.readFileSync(artifact).readUInt32LE(4), 0, 'gzip mtime 0');
    });
    it('contains the app entry, the frontend modules and identity.json flat in javascript/', () => {
        assert.ok(byName['javascript/app.js'].data.equals(fs.readFileSync(path.join(APP_DIR, 'main.js'))), 'main.js -> app.js');
        const expect = ['lampa_frontend.js'];
        fs.readdirSync(path.join(ROOT, 'src', 'frontend')).filter(n => /\.js$/.test(n)).forEach(n => expect.push(n));
        fs.readdirSync(path.join(ROOT, 'src', 'shared')).filter(n => /\.js$/.test(n)).forEach(n => expect.push(n));
        expect.forEach(n => assert.ok(byName['javascript/' + n], 'javascript/' + n));
        ['native_image_bridge.js', 'ipc_protocol.js', 'browser_shutdown.js'].forEach(n => assert.ok(byName['javascript/' + n], n));
        assert.deepStrictEqual(JSON.parse(byName['javascript/identity.json'].data.toString('utf8')), identity);
        assert.ok(byName['javascript/native_image_bridge.js'].data.equals(fs.readFileSync(path.join(ROOT, 'src', 'frontend', 'native_image_bridge.js'))));
    });
    it('ships the kit runtime with the Browser shutdown patch and the Ubuntu fonts', () => {
        const mgu = byName['javascript/kit/mgu.js'].data.toString('utf8');
        assert.ok(mgu.indexOf("require('../browser_shutdown').run(() => process.exit(0))") >= 0);
        assert.ok(mgu.indexOf('setTimeout(() => process.exit(0), 200)') < 0);
        ['label.json', 'bold.json', 'light.json'].forEach(n =>
            assert.ok(byName['javascript/kit/fonts/' + n].data.equals(fs.readFileSync(path.join(ROOT, 'assets', 'ui-fonts', n))), n));
        assert.ok(byName['javascript/kit/fonts/UFL-LICENSE.txt']);
        assert.ok(byName['javascript/kit/LICENSE.idrive7-apps']);
    });
    it('release package: no node_modules/oap-sdk; license notices kept', () => {
        assert.deepStrictEqual(entries.filter(e => /^node_modules\//.test(e.name)).map(e => e.name), []);
        assert.ok(byName.LICENSE && byName['THIRD_PARTY_NOTICES.md']);
        assert.ok(byName['licenses/mgu-browser-MIT.txt'] && byName['licenses/idrive7-apps-MIT.txt']);
    });
    it('package.json: name/version, ID7, MIT, mguRequires from mgu-repo.json, loggingId', () => {
        const p = JSON.parse(byName['package.json'].data.toString('utf8'));
        assert.strictEqual(p.name, APP);
        assert.strictEqual(p.version, VERSION);
        assert.strictEqual(p.main, 'javascript/app.js');
        assert.deepStrictEqual(p.mguHmi, ['ID7']);
        assert.strictEqual(p.license, 'MIT');
        assert.deepStrictEqual(p.mguRequires, repo.apps.requires);
        assert.strictEqual(p.oapAppSettings.loggingId, read('apps/' + APP + '/app.json').loggingId);
    });
    it('RHMI data uses the committed icon; the manifest has the speed signal', () => {
        const icon = byName['rhmiData/variantGroups/Common/images/' + APP + '_icon.png'];
        assert.ok(icon && icon.data.equals(fs.readFileSync(path.join(APP_DIR, 'icon.png'))));
        const manifest = byName['manifest.json'].data.toString('utf8');
        assert.ok(manifest.indexOf('de.bmw.infotainment.vehicle.Vehicle2') >= 0);
        assert.ok(manifest.indexOf('statusCarSpeed2') >= 0);
    });
    it('is deterministic (a second build gives the same bytes)', function () {
        this.timeout(120000);
        const r = build(path.join(tmp, 'out2'));
        assert.strictEqual(r.status, 0, r.stdout + r.stderr);
        const h = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
        assert.strictEqual(h(path.join(tmp, 'out2', APP + '@' + VERSION + '.tgz')), h(artifact));
    });
    it('refuses a version that differs from app.json', () => {
        const out = path.join(tmp, 'bad-version');
        const r = cp.spawnSync('python3', [path.join(ROOT, 'tools', 'build_store.py'), '--app', APP, '--version', '9.9.9', '--source', 'apps/' + APP, '--release-package'],
            { cwd: ROOT, encoding: 'utf8', env: Object.assign({}, process.env, { MGU_OUT: out }) });
        assert.notStrictEqual(r.status, 0);
        assert.ok(/differs from app\.json/.test(r.stderr), r.stderr);
    });
    it('refuses an app id other than identity.json appId', () => {
        const r = cp.spawnSync('python3', [path.join(ROOT, 'tools', 'build_store.py'), '--app', 'mgu_browser', '--version', VERSION, '--source', 'apps/' + APP, '--release-package'],
            { cwd: ROOT, encoding: 'utf8', env: Object.assign({}, process.env, { MGU_OUT: path.join(tmp, 'bad-id') }) });
        assert.notStrictEqual(r.status, 0);
        assert.ok(/identity\.json/.test(r.stderr), r.stderr);
    });
    it('refuses a non-empty MGU_OUT and a missing MGU_OUT', () => {
        const out = path.join(tmp, 'full');
        fs.mkdirSync(out); fs.writeFileSync(path.join(out, 'x'), 'x');
        let r = build(out);
        assert.notStrictEqual(r.status, 0);
        assert.ok(/MGU_OUT must be empty/.test(r.stderr), r.stderr);
        r = build('', [], { MGU_OUT: '' });
        assert.notStrictEqual(r.status, 0);
        assert.ok(/MGU_OUT must name/.test(r.stderr), r.stderr);
    });
    it('without --release-package it needs the Store-supplied oap-sdk/', function () {
        if (fs.existsSync(path.join(ROOT, 'oap-sdk', 'index.js'))) return this.skip('a local oap-sdk/ exists');
        const r = cp.spawnSync('python3', [path.join(ROOT, 'tools', 'build_store.py'), '--app', APP, '--version', VERSION, '--source', 'apps/' + APP],
            { cwd: ROOT, encoding: 'utf8', env: Object.assign({}, process.env, { MGU_OUT: path.join(tmp, 'no-sdk') }) });
        assert.notStrictEqual(r.status, 0);
        assert.ok(/donor SDK/.test(r.stderr), r.stderr);
    });
});

describe('dev/emu.js staging', () => {
    let dev;
    before(function () {
        this.timeout(60000);
        if (!fs.existsSync(path.join(ROOT, '.kit', 'KIT_COMMIT'))) return this.skip('no .kit/: run python3 tools/fetch_kit.py');
        dev = fs.mkdtempSync(path.join(os.tmpdir(), 'mgu-lampa-dev-'));
        for (let i = 0; i < 2; i++) {   // the second run proves the patches are idempotent
            const r = cp.spawnSync(process.execPath, [path.join(ROOT, 'dev', 'emu.js'), '--stage-only', '--dev-dir', dev], { cwd: ROOT, encoding: 'utf8' });
            assert.strictEqual(r.status, 0, r.stdout + r.stderr);
        }
    });
    after(() => { if (dev) rmrf(dev); });

    it('stages the app flat with shared and frontend modules', () => {
        const app = path.join(dev, 'apps', APP);
        ['app.json', 'main.js', 'icon.png', 'identity.json', 'ipc_protocol.js', 'native_image_bridge.js', 'lampa_frontend.js']
            .forEach(n => assert.ok(fs.existsSync(path.join(app, n)), n));
        assert.deepStrictEqual(fs.readdirSync(path.join(dev, 'apps')), [APP]);
    });
    it('applies the development kit patches exactly once', () => {
        const emu = fs.readFileSync(path.join(dev, 'kit', 'tools', 'emu.js'), 'utf8');
        assert.ok(emu.indexOf('const col = !mine && x < BACK_COL.w && y < BACK_COL.h;') >= 0);
        assert.strictEqual(emu.split('mgu-lampa dev: long press').length, 2);
        assert.ok(fs.readFileSync(path.join(dev, 'kit', 'tools', 'build.py'), 'utf8').indexOf("f == 'identity.json'") >= 0);
        assert.ok(fs.readFileSync(path.join(dev, 'kit', 'runtime', 'mgu.js'), 'utf8').indexOf("require('../browser_shutdown')") >= 0);
        assert.ok(fs.readFileSync(path.join(dev, 'kit', 'runtime', 'fonts', 'label.json')).equals(fs.readFileSync(path.join(ROOT, 'assets', 'ui-fonts', 'label.json'))));
        assert.ok(fs.existsSync(path.join(dev, 'oap-sdk', 'index.js')));
        // the verified source tree stays pristine
        assert.ok(fs.readFileSync(path.join(ROOT, '.kit', 'kit', 'tools', 'emu.js'), 'utf8').indexOf('mgu-lampa dev') < 0);
    });
    it('the patched emulator build copies identity.json into the app', function () {
        this.timeout(60000);
        if (!hasPython()) return this.skip('python3 missing');
        const r = cp.spawnSync('python3', [path.join(dev, 'kit', 'tools', 'build.py'), APP], { cwd: dev, encoding: 'utf8' });
        assert.strictEqual(r.status, 0, r.stdout + r.stderr);
        const js = path.join(dev, 'dist', APP, 'source', 'javascript');
        assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(js, 'identity.json'), 'utf8')), identity);
        assert.ok(fs.existsSync(path.join(js, 'app.js')) && fs.existsSync(path.join(js, 'lampa_frontend.js')));
    });
});
