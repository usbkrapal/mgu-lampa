'use strict';
// Packaging metadata (ARCHITECTURE §7, §9 manifest.test.js; DECISIONS #2):
// mgu-repo.json vs apps/<id>/app.json vs src/shared/identity.json vs
// package.json, the icon, and (when present) the runtime units.
const fs = require('fs'), path = require('path'), zlib = require('zlib'), assert = require('assert');
const { describe, it } = require('./run');

const ROOT = path.resolve(__dirname, '..');
const read = rel => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const identity = read('src/shared/identity.json');
const repo = read('mgu-repo.json');
const pkg = read('package.json');
const APP_DIR = 'apps/' + identity.appId;
const app = read(APP_DIR + '/app.json');
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
// loggingIds already used by known MGU apps (ARCHITECTURE §7.2).
const TAKEN_LOGGING_IDS = ['OA93', 'OA94', 'OA95', 'OA96', 'OA97', 'OA98', 'OA99', 'OA9A', 'OA9B', 'OA9C', 'OA9D', 'OA9E', 'OA9F',
    'OAA0', 'OAA2', 'OAA4', 'OASM', 'OALC'];

describe('mgu-repo.json', () => {
    it('is a schema-1 apps source for ID7 built by tools/build_store.py', () => {
        assert.strictEqual(repo.schema, 1);
        const a = repo.apps;
        assert.strictEqual(a.path, 'apps/*');
        assert.strictEqual(a.manifest, 'app.json');
        assert.strictEqual(a.icon, 'icon.png');
        assert.deepStrictEqual(a.mguHmi, ['ID7']);
        assert.deepStrictEqual(a.build, {
            python: 'tools/build_store.py',
            args: ['--app', '{id}', '--version', '{version}', '--source', '{dir}'],
            sdk: 'oap-sdk', network: true
        });
        assert.ok(fs.existsSync(path.join(ROOT, a.build.python)));
    });
    it('requires the runtime tool, the shared engine and the Store platform (§7.1)', () => {
        assert.deepStrictEqual(repo.apps.requires, {
            'mgu-lampa': pkg.version,
            'mgu-browser-engine': '0.1.0',
            'mgu-uplink': '0.7.3',
            'mgu-render': '0.6.11',
            'mgu-deploy': '0.7.17'
        });
        assert.ok(Object.prototype.hasOwnProperty.call(repo.apps.requires, identity.toolId), 'requires names identity.toolId');
        Object.keys(repo.apps.requires).forEach(k => assert.ok(SEMVER.test(repo.apps.requires[k]), k));
        assert.ok(!repo.apps.requires.mgu_browser && !repo.apps.requires['mgu-browser'], 'never requires the Browser runtime');
    });
    it('the runtime tool version follows the app version', () => {
        assert.strictEqual(repo.apps.requires[identity.toolId], app.version);
    });
});

describe('apps/', () => {
    it('contains exactly the app named by identity.json', () => {
        const apps = fs.readdirSync(path.join(ROOT, 'apps')).filter(n => fs.existsSync(path.join(ROOT, 'apps', n, 'app.json')));
        assert.deepStrictEqual(apps, [identity.appId]);
    });
    it('main.js only loads the frontend', () => {
        const main = fs.readFileSync(path.join(ROOT, APP_DIR, 'main.js'), 'utf8');
        assert.ok(/require\('\.\/lampa_frontend'\)/.test(main));
        assert.ok(fs.existsSync(path.join(ROOT, APP_DIR, 'lampa_frontend.js')));
    });
});

describe('app.json (§7.2, DECISIONS #2)', () => {
    it('identity: id from identity.json, title Lampa, version = package.json', () => {
        assert.strictEqual(app.id, identity.appId);
        assert.strictEqual(app.id, 'lampa');
        assert.strictEqual(app.title, 'Lampa');
        assert.ok(SEMVER.test(app.version));
        assert.strictEqual(app.version, pkg.version);
        assert.strictEqual(app.vendor, 'custom');
        assert.deepStrictEqual(app.mguHmi, ['ID7']);
    });
    it('loggingId is 4 characters and not taken', () => {
        assert.ok(/^[A-Z0-9]{4}$/.test(app.loggingId), app.loggingId);
        assert.ok(TAKEN_LOGGING_IDS.indexOf(app.loggingId) < 0, app.loggingId + ' is taken');
    });
    it('description is Russian, says content is not included and that it is experimental', () => {
        assert.ok(/[а-яё]/i.test(app.description));
        assert.ok(/Контент не входит/.test(app.description));
        assert.ok(/[Ээ]кспериментальн/.test(app.description));
        assert.ok(Buffer.byteLength(app.description) < 1024);
    });
    it('resource limits', () => {
        assert.strictEqual(app.maxDiskUsage, 33554432);
        assert.strictEqual(app.cpuLimit, 60);
        assert.strictEqual(app.memoryKB, 196608);
    });
    it('signals: optional GENIVI audio, mandatory vehicle speed (video gate fails closed)', () => {
        const s = app.signals;
        assert.deepStrictEqual(Object.keys(s).sort(), ['de.bmw.infotainment.vehicle.Vehicle2',
            'org.genivi.am.commandinterface.CommandControl', 'org.genivi.am.routinginterface.RoutingControlObserver']);
        assert.ok(s['org.genivi.am.commandinterface.CommandControl']._optional);
        assert.deepStrictEqual(s['org.genivi.am.commandinterface.CommandControl']._methods,
            ['connect', 'disconnect', 'getListMainConnections', 'getListMainSources']);
        assert.ok(s['org.genivi.am.routinginterface.RoutingControlObserver']._optional);
        const v = s['de.bmw.infotainment.vehicle.Vehicle2'];
        assert.strictEqual(v.statusCarSpeed2, 'rs');
        assert.strictEqual(v._optional, undefined);
    });
    it('one full-screen canvas screen with menu/back/close buttons', () => {
        assert.strictEqual(app.screens.length, 1);
        const m = app.screens[0];
        assert.strictEqual(m.name, 'MAIN');
        assert.strictEqual(m.kind, 'canvas');
        assert.strictEqual(m.bar, false);
        assert.deepStrictEqual(m.buttons.map(b => b[0]), ['BTN_HOME', 'BTN_BACK', 'BTN_STOP']);
        m.buttons.forEach(b => assert.ok(/[а-я]/i.test(b[1]), 'Russian label ' + b[1]));
        assert.deepStrictEqual(app.settings, []);
        assert.deepStrictEqual(app.config, {});
    });
    it('pre-registers no Lampa plugin, parser or source', () => {
        const text = JSON.stringify(app) + JSON.stringify(repo);
        assert.ok(!/plugin|parser|torrent|jackett/i.test(text));
    });
});

describe('icon.png', () => {
    const file = path.join(ROOT, APP_DIR, 'icon.png'), png = fs.readFileSync(file);
    const { crc32, iconPng } = require('../tools/make_icon');
    function chunks(buf) {
        const out = [];
        let at = 8;
        while (at < buf.length) {
            const len = buf.readUInt32BE(at), type = buf.toString('ascii', at + 4, at + 8), data = buf.slice(at + 8, at + 8 + len);
            assert.strictEqual(buf.readUInt32BE(at + 8 + len), crc32(buf.slice(at + 4, at + 8 + len)), 'CRC of ' + type);
            out.push({ type: type, data: data });
            at += 12 + len;
        }
        return out;
    }
    it('is a valid 140x140 8-bit RGBA PNG', () => {
        assert.ok(png.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])));
        const c = chunks(png), ihdr = c[0].data;
        assert.strictEqual(c[0].type, 'IHDR');
        assert.strictEqual(c[c.length - 1].type, 'IEND');
        assert.strictEqual(ihdr.readUInt32BE(0), 140);
        assert.strictEqual(ihdr.readUInt32BE(4), 140);
        assert.strictEqual(ihdr[8], 8);
        assert.strictEqual(ihdr[9], 6);
        assert.ok(png.length < 64 * 1024);
    });
    it('transparent background, glyph only in the accent #78bfff', () => {
        const idat = Buffer.concat(chunks(png).filter(x => x.type === 'IDAT').map(x => x.data));
        const raw = zlib.inflateSync(idat), stride = 140 * 4 + 1;
        let opaque = 0;
        for (let y = 0; y < 140; y++) {
            assert.strictEqual(raw[y * stride], 0, 'filter none');
            for (let x = 0; x < 140; x++) {
                const o = y * stride + 1 + x * 4, a = raw[o + 3];
                if (!a) continue;
                assert.deepStrictEqual([raw[o], raw[o + 1], raw[o + 2]], [0x78, 0xbf, 0xff]);
                if (a === 255) opaque++;
            }
        }
        [[0, 0], [139, 0], [0, 139], [139, 139], [70, 2]].forEach(p => assert.strictEqual(raw[p[1] * stride + 1 + p[0] * 4 + 3], 0, 'transparent ' + p));
        assert.ok(opaque > 1500, 'glyph has substance (' + opaque + ' opaque px)');
    });
    // Compare decoded pixels, not PNG bytes: zlib's compressed output differs
    // between Node/zlib versions even at the same level.
    it('is current (node tools/make_icon.js regenerates the same pixels)', () => {
        const pixels = buf => zlib.inflateSync(Buffer.concat(chunks(buf).filter(x => x.type === 'IDAT').map(x => x.data)));
        assert.ok(pixels(iconPng()).equals(pixels(png)), 'run: node tools/make_icon.js');
    });
});

describe('identity consistency', () => {
    it('package.json is private MIT and versioned with the app', () => {
        assert.strictEqual(pkg.private, true);
        assert.strictEqual(pkg.license, 'MIT');
        assert.strictEqual(pkg.scripts.emu, 'node dev/emu.js');
        assert.strictEqual(pkg.scripts.fake, 'node dev/fake_backend.js');
    });
    it('dev tooling exists', () => {
        ['dev/emu.js', 'dev/fake_backend.js', 'dev/oap-sdk-stub/index.js', 'dev/oap-sdk-stub/package.json', 'tools/make_icon.js']
            .forEach(f => assert.ok(fs.existsSync(path.join(ROOT, f)), f));
        assert.strictEqual(read('dev/oap-sdk-stub/package.json').name, 'oap-sdk');
    });
});

// Runtime packaging is written elsewhere; check it when it exists.
describe('runtime units (when present)', () => {
    const unitsDir = path.join(ROOT, 'units');
    const units = fs.existsSync(unitsDir) ? fs.readdirSync(unitsDir).filter(n => /\.service$/.test(n)) : [];
    it('ExecStart runs from <root>/current/ with the system node', function () {
        if (!units.length) return this.skip('no units/ yet');
        units.forEach(name => {
            const text = fs.readFileSync(path.join(unitsDir, name), 'utf8'), m = /^ExecStart=(.*)$/m.exec(text);
            assert.ok(m, name + ' has ExecStart');
            assert.ok(m[1].indexOf('/usr/bin/node ' + identity.root + '/current/') === 0, name + ': ' + m[1]);
            assert.ok(name.indexOf(identity.toolId + '-') === 0, name + ' is named after the tool');
        });
    });
    it('release/build.py recmgr names match the unit files', function () {
        const build = path.join(ROOT, 'release', 'build.py');
        if (!units.length || !fs.existsSync(build)) return this.skip('no release/build.py or units yet');
        const m = /['"]recmgr['"]\s*:\s*\[([^\]]*)\]/.exec(fs.readFileSync(build, 'utf8'));
        // (a list derived from the unit names is consistent by construction)
        if (!m || !/^\s*(['"][^'"]+['"]\s*,?\s*)+$/.test(m[1])) return this.skip('recmgr is not a literal list');
        const names = (m[1].match(/['"]([^'"]+)['"]/g) || []).map(s => s.slice(1, -1));
        assert.ok(names.length > 0);
        names.forEach(n => assert.ok(units.indexOf(n + '.service') >= 0, 'unit for recmgr ' + n));
    });
});
