'use strict';
// runtime/setup.js app identity, UID collision checks, and the identity-driven
// names in runtime/{identity,activate,startup_status}.js.
const assert = require('assert'), fs = require('fs'), path = require('path');
const { describe, it } = require('./run');
const { mkdtemp, rmrf } = require('./lib/runtime_tmp');
const identity = require('../runtime/identity');
const setup = require('../runtime/setup');

const ID = JSON.parse(fs.readFileSync(path.join(__dirname, '../src/shared/identity.json'), 'utf8'));

describe('runtime identity', () => {
    it('loads src/shared/identity.json and validates it', () => {
        const id = identity();
        assert.strictEqual(id.appId, ID.appId);
        assert.strictEqual(id.appId, 'lampa');
        assert.strictEqual(id.serviceUid, 3917);
        assert.strictEqual(id.root, '/var/opt/' + id.toolId);
    });
    it('rejects identities that would be unsafe in a RegExp, a path or C source', () => {
        const bad = [
            { appId: 'lam.pa' }, { appId: 'Lampa' }, { appId: 'a|b' }, { appId: '' },
            { serviceUid: 0 }, { serviceUid: 12203 }, { serviceUid: '3917' },
            { root: '/var/opt/other' }, { wifiSocket: '/run/x/../y.sock' }, { statusFile: 'relative/status.json' },
            { backendSocket: '/tmp/backend.sock' }, { enginePrefix: '/var/opt/mgu-browser-engine/versions' },
            { uidsTxt: '/var/opt/public/"quote".txt' }
        ];
        for (const change of bad) assert.throws(() => identity.validate(Object.assign({}, ID, change)), /Invalid|must/, JSON.stringify(change));
        assert.strictEqual(identity.validate(Object.assign({}, ID)).appId, 'lampa');
    });
    it('escapeRegExp neutralises metacharacters', () => {
        assert.ok(new RegExp('^' + identity.escapeRegExp('a.b') + '$').test('a.b'));
        assert.ok(!new RegExp('^' + identity.escapeRegExp('a.b') + '$').test('axb'));
    });
});

describe('setup.appUid (uids.txt)', () => {
    it('accepts <uid>=lampa from identity.json', () => {
        assert.strictEqual(setup.appUid('12225=robertn_store\n13001=lampa\n'), 13001);
        assert.strictEqual(setup.appUid('  13001=lampa  \r\n'), 13001);
        assert.strictEqual(setup.appUid('12203=lampa\n'), 12203);
        assert.strictEqual(setup.appUid('65535=lampa\n'), 65535);
    });
    it('ignores other apps, including names that only start or end with lampa', () => {
        assert.strictEqual(setup.appUid('13001=mgu_browser\n'), null);
        assert.strictEqual(setup.appUid('13001=lampa_cinema\n'), null);
        assert.strictEqual(setup.appUid('13001=xlampa\n13002=lampa2\n13003=lampa=x\n'), null);
        assert.strictEqual(setup.appUid(''), null);
    });
    it('rejects duplicates and out-of-range UIDs', () => {
        assert.throws(() => setup.appUid('13001=lampa\n13002=lampa\n'), /duplicate/);
        assert.throws(() => setup.appUid('12202=lampa\n'), /identity/);
        assert.throws(() => setup.appUid('0=lampa\n'), /identity/);
        assert.throws(() => setup.appUid('65536=lampa\n'), /identity/);
    });
    it('uses the given app id literally (no pattern injection)', () => {
        assert.strictEqual(setup.appUid('13001=aXb\n', 'a.b'), null);
        assert.strictEqual(setup.appUid('13001=a.b\n', 'a.b'), 13001);
    });
});

describe('UID 3917 collision checks', () => {
    it('/etc/passwd: another account with our UID is a conflict, our own tool account is not', () => {
        const passwd = 'root:x:0:0:root:/root:/bin/sh\nmgu-lampa:x:3917:3917::/:/bin/false\ntailscale:x:3910:3910::/:/bin/false\n';
        assert.strictEqual(setup.passwdConflict(passwd, 3917, 'mgu-lampa'), null);
        assert.strictEqual(setup.passwdConflict(passwd + 'intruder:x:3917:100::/:/bin/sh\n', 3917, 'mgu-lampa'), 'intruder');
        assert.strictEqual(setup.passwdConflict('weird:x:03917x:0::/:/bin/sh\nshort:x\n', 3917, 'mgu-lampa'), null);
        assert.strictEqual(setup.passwdConflict('', 3917, 'mgu-lampa'), null);
    });
    it('mgu-uplink uids.d: numeric uids, # comments, any whitespace', () => {
        assert.deepStrictEqual(setup.uplinkUids('# tailscale\n3910\n 3911 3912,3913 # 3917 in a comment\nabc 99x\n'), [3910, 3911, 3912, 3913]);
    });
    it('another component registering 3917 is a conflict; our own drop-in is not', () => {
        assert.strictEqual(setup.uplinkConflict({ 'mgu-lampa': '3917\n', 'mgu-browser': '3911\n', tailscale: '3910' }, 3917, 'mgu-lampa'), null);
        assert.strictEqual(setup.uplinkConflict({ 'mgu-lampa': '3917\n', 'drplay': '3912\n3917\n' }, 3917, 'mgu-lampa'), 'drplay');
        assert.strictEqual(setup.uplinkConflict({}, 3917, 'mgu-lampa'), null);
    });
    it('reads only root-owned regular drop-ins (others are ignored, a missing folder is fine)', () => {
        const dir = mkdtemp('lu-');
        try {
            fs.writeFileSync(path.join(dir, 'other'), '3917\n');
            fs.symlinkSync(path.join(dir, 'other'), path.join(dir, 'link'));
            const files = setup.readUplinkDropIns(dir);
            if (process.getuid() === 0) assert.deepStrictEqual(Object.keys(files), ['other']);
            else assert.deepStrictEqual(files, {});
            assert.deepStrictEqual(setup.readUplinkDropIns(path.join(dir, 'missing')), {});
        } finally { rmrf(dir); }
    });
    it('the drop-in folder is the one mgu-deploy writes', () => {
        assert.strictEqual(setup.UPLINK_UIDS_DIR, '/var/opt/mgu-uplink/uids.d');
    });
});

describe('setup: engine and file checks', () => {
    it('accepts only versioned engine paths under the identity prefix', () => {
        const re = setup.engineRe(ID.enginePrefix);
        assert.ok(re.test('/var/opt/mgu-browser-engine/versions/0.1.0/engine'));
        assert.ok(!re.test('/var/opt/mgu-browser-engine/versions/0.1/engine'));
        assert.ok(!re.test('/var/opt/mgu-browser-engine/versions/0.1.0/engine/x'));
        assert.ok(!re.test('/var/opt/mgu-browser-engineXversions/0.1.0/engine'));
        assert.ok(!re.test('/tmp/var/opt/mgu-browser-engine/versions/0.1.0/engine'));
    });
    it('readOwned refuses links, wrong owners, writable modes and oversized files', () => {
        const dir = mkdtemp('lr-'), file = path.join(dir, 'uids.txt');
        try {
            fs.writeFileSync(file, '13001=lampa\n'); fs.chownSync(file, process.getuid(), process.getgid()); fs.chmodSync(file, 0o640);
            assert.strictEqual(setup.appUid(setup.readOwned(file, [process.getuid()], 100)), 13001);
            assert.throws(() => setup.readOwned(file, [process.getuid() + 1], 100), /Unsafe/);
            assert.throws(() => setup.readOwned(file, [process.getuid()], 2), /Unsafe/);
            fs.chmodSync(file, 0o660);
            assert.throws(() => setup.readOwned(file, [process.getuid()], 100), /Unsafe/);
            assert.strictEqual(setup.readOwned(file, [process.getuid()], 100, process.getgid()), '13001=lampa\n');
            fs.chmodSync(file, 0o662);
            assert.throws(() => setup.readOwned(file, [process.getuid()], 100, process.getgid()), /Unsafe/);
            fs.chmodSync(file, 0o640); fs.symlinkSync(file, path.join(dir, 'link'));
            assert.throws(() => setup.readOwned(path.join(dir, 'link'), [process.getuid()], 100));
        } finally { rmrf(dir); }
    });
    it('prepare() refuses to run without root', () => {
        if (process.getuid() === 0) return;
        assert.throws(() => setup.prepare(), /Root setup required/);
    });
});

describe('identity-driven names in the runtime', () => {
    it('activate.js gates on the two mgu-lampa units in both recmgr sections', () => {
        const activate = require('../runtime/activate');
        assert.deepStrictEqual(activate.UNITS, ['mgu-lampa-wifi.service', 'mgu-lampa-backend.service']);
        const both = '[Whitelist]\nmgu-lampa-backend\nmgu-lampa-wifi\n[WhitelistExitSuccess]\nmgu-lampa-backend\nmgu-lampa-wifi # x\n';
        assert.strictEqual(activate.listsAll(both), true);
        assert.strictEqual(activate.listsAll('[Whitelist]\nmgu-lampa-backend\nmgu-lampa-wifi\n'), false);
        assert.strictEqual(activate.listsAll(both.replace(/mgu-lampa/g, 'mgu-browser')), false);
    });
    it('activate.recover() asks for a reboot when recmgr has not loaded the units this boot', () => {
        const activate = require('../runtime/activate');
        const r = activate.recover({ fs: { realpathSync: () => { throw new Error('no'); } }, execute: () => { throw new Error('must not run'); } });
        assert.ok(r.reboot && /Lampa/.test(r.reboot));
    });
    it('startup_status records fixed states only', () => {
        const ss = require('../runtime/startup_status');
        assert.deepStrictEqual(ss.record('running', '0.1.0', { appUid: 13001, code: 3, signal: 'SIGTERM', afterSeconds: 4, junk: 'x' }, 0, 42),
            { state: 'running', version: '0.1.0', at: '1970-01-01T00:00:00.000Z', pid: 42, appUid: 13001, code: 3, signal: 'SIGTERM', afterSeconds: 4 });
        assert.deepStrictEqual(ss.record('starting', 'evil\nversion', { appUid: 5, signal: 'SIGUSR1' }, 0, 1), { state: 'starting', version: '', at: '1970-01-01T00:00:00.000Z', pid: 1 });
        assert.throws(() => ss.record('pwned', '0.1.0'), /Invalid/);
    });
    it('check.js inspects the identity status file and backend socket', () => {
        const check = require('../runtime/check');
        const io = { realpathSync: () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); } };
        assert.strictEqual(check.inspect({ fs: io, version: '0.1.0', identity: { serviceUid: 3917, appUid: 13001, ready: true } }), 'startup-status-unavailable');
        const src = fs.readFileSync(path.join(__dirname, '../runtime/check.js'), 'utf8');
        assert.ok(/ID\.statusFile/.test(src) && /ID\.backendSocket/.test(src));
    });
    it('no runtime/network file hardcodes the Browser identity', () => {
        for (const dir of ['runtime', 'network']) {
            for (const name of fs.readdirSync(path.join(__dirname, '..', dir))) {
                if (!/\.js$/.test(name)) continue;
                const text = fs.readFileSync(path.join(__dirname, '..', dir, name), 'utf8').replace(/pllanaio\/mgu-browser/g, '');
                assert.ok(!/mgu_browser|\/mgu-browser\/|3911|lampa_cinema/.test(text), dir + '/' + name);
                assert.ok(!/=lampa\\s|'lampa'|"lampa"/.test(text), dir + '/' + name + ' must read the app id from identity.json');
            }
        }
    });
});
