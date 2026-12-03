'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto'), assert = require('assert');
const { describe, it, before, after } = require('./run');
const { check } = require('../tools/vendor_check');

const ROOT = path.resolve(__dirname, '..');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');

function rmTree(p) {
    let st;
    try { st = fs.lstatSync(p); } catch (e) { return; }
    if (st.isDirectory()) { for (const n of fs.readdirSync(p)) rmTree(path.join(p, n)); fs.rmdirSync(p); } else fs.unlinkSync(p);
}
function mkdirs(p) { if (!fs.existsSync(p)) { mkdirs(path.dirname(p)); fs.mkdirSync(p); } }

describe('vendor_check on the repository', () => {
    it('backend and frontend vendored files match VENDOR.json', () => {
        const r = check(ROOT);
        assert.deepStrictEqual(r.errors, []);
        assert.ok(r.checked >= 30, 'expected the vendored closure, got ' + r.checked);
    });
    it('VENDOR.json pins upstream commit fe5398a and excludes the phone remote', () => {
        const doc = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/backend/VENDOR.json'), 'utf8'));
        assert.strictEqual(doc.upstream, 'pllanaio/mgu-browser');
        assert.ok(/^fe5398a/.test(doc.commit));
        for (const n of ['remote_control.js', 'remote_features.js', 'remote_page.js', 'qr_code.js']) {
            assert.ok(!doc.files[n], n + ' must not be vendored');
            assert.ok(!fs.existsSync(path.join(ROOT, 'src/backend', n)), n + ' must not exist in src/backend');
        }
        for (const n of Object.keys(doc.forked || {})) assert.ok(String(doc.forked[n]).trim(), 'forked ' + n + ' needs a reason');
    });
    it('frontend VENDOR.json lists the five verbatim frontend modules', () => {
        const doc = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/frontend/VENDOR.json'), 'utf8'));
        assert.deepStrictEqual(Object.keys(doc.files).sort(),
            ['browser_layout.js', 'browser_shutdown.js', 'browser_vehicle_audio.js', 'native_image_bridge.js', 'visibility_gate.js']);
    });
});

describe('vendor_check rules (temp tree)', () => {
    let tmp;
    const write = (rel, text) => { mkdirs(path.dirname(path.join(tmp, rel))); fs.writeFileSync(path.join(tmp, rel), text); };
    const manifest = (extra) => {
        const doc = { upstream: 'pllanaio/mgu-browser', commit: 'f'.repeat(40), files: { 'a.js': sha('A'), 'p.js': sha('P') }, shared: ['p.js'], forked: {} };
        Object.keys(extra || {}).forEach(k => { doc[k] = extra[k]; });
        write('src/backend/VENDOR.json', JSON.stringify(doc));
    };
    before(() => {
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mgu-lampa-vendor-'));
        write('src/frontend/VENDOR.json', JSON.stringify({ upstream: 'pllanaio/mgu-browser', commit: 'e'.repeat(40), files: {}, forked: {} }));
    });
    after(() => rmTree(tmp));
    it('passes for identical files, including shared ones', () => {
        write('src/backend/a.js', 'A');
        write('src/shared/p.js', 'P');
        manifest();
        assert.deepStrictEqual(check(tmp).errors, []);
    });
    it('fails on a modified file that is not listed as forked', () => {
        write('src/backend/a.js', 'A2');
        manifest();
        assert.strictEqual(check(tmp).errors.length, 1);
    });
    it('accepts a modified file listed in forked with a reason', () => {
        write('src/backend/a.js', 'A2');
        manifest({ forked: { 'a.js': 'Lampa bootstrap hook' } });
        assert.deepStrictEqual(check(tmp).errors, []);
    });
    it('rejects forked entries without a reason or for unknown files', () => {
        manifest({ forked: { 'a.js': '' } });
        assert.ok(check(tmp).errors.some(e => /needs a reason/.test(e)));
        manifest({ forked: { 'zzz.js': 'x' } });
        assert.ok(check(tmp).errors.some(e => /not a vendored file/.test(e)));
    });
    it('reports missing files', () => {
        write('src/backend/a.js', 'A');
        fs.unlinkSync(path.join(tmp, 'src/shared/p.js'));
        manifest();
        assert.ok(check(tmp).errors.some(e => /p\.js missing/.test(e)));
    });
});
