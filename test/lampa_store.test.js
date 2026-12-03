'use strict';
const { describe, it, assert, beforeEach, afterEach } = require('./run');
const fs = require('fs'), os = require('os'), path = require('path');
const LampaStore = require('../src/frontend/lampa_store');
const identity = require('../src/shared/identity.json');

const DEFAULTS = { startMode: 'menu', axis: 'auto', zoom: 100, server: 'http://lampa.mx/', driveMode: 'pause', allowWarned: false };

describe('lampa_store', () => {
    let dir;
    beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lampa-store-')); });
    afterEach(() => {
        for (const n of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, n));
        fs.rmdirSync(dir);
    });
    const file = () => path.join(dir, 'lampa-state.json');

    it('defaults when the file is missing', () => {
        const s = new LampaStore(dir);
        assert.deepStrictEqual(s.load(), DEFAULTS);
        assert.strictEqual(DEFAULTS.server, identity.home);
        assert.strictEqual(s.lastError, null);
        assert.ok(!fs.existsSync(file()));
    });
    it('set/update persist atomically with mode 0600 and survive a reload', () => {
        const s = new LampaStore(dir);
        s.load();
        assert.strictEqual(s.set('zoom', 125), true);
        assert.strictEqual(s.update({ axis: 'horizontal', startMode: 'lampa', server: identity.mirror }), true);
        assert.strictEqual(s.set('zoom', 125), false);                     // unchanged: no write
        assert.ok(!fs.existsSync(file() + '.partial'));
        if (process.platform !== 'win32') assert.strictEqual(fs.statSync(file()).mode & 0o777, 0o600);
        const again = new LampaStore(dir);
        assert.deepStrictEqual(again.load(), Object.assign({}, DEFAULTS, { zoom: 125, axis: 'horizontal', startMode: 'lampa', server: 'https://yumata.github.io/lampa/' }));
    });
    it('rejects invalid values and unknown keys', () => {
        const s = new LampaStore(dir);
        s.load();
        assert.strictEqual(s.set('zoom', 150), false);
        assert.strictEqual(s.set('server', 'http://evil.example/'), false);
        assert.strictEqual(s.set('axis', 'diagonal'), false);
        assert.strictEqual(s.set('driveMode', 'fast'), false);
        assert.strictEqual(s.set('startMode', 'x'), false);
        assert.strictEqual(s.set('allowWarned', 'yes'), false);
        assert.strictEqual(s.set('__proto__', {}), false);
        assert.strictEqual(s.update({ evil: 1 }), false);
        assert.strictEqual(s.update(null), false);
        assert.deepStrictEqual(s.data(), DEFAULTS);
    });
    it('corrupt, oversized or hostile files give the defaults', () => {
        fs.writeFileSync(file(), '{not json');
        const s = new LampaStore(dir);
        assert.deepStrictEqual(s.load(), DEFAULTS);
        assert.ok(s.lastError);
        fs.writeFileSync(file(), JSON.stringify({ zoom: 125, pad: 'x'.repeat(17000) }));
        assert.deepStrictEqual(new LampaStore(dir).load(), DEFAULTS);
        fs.writeFileSync(file(), JSON.stringify({ zoom: 125, server: 'javascript:alert(1)', axis: 7, extra: 1 }));
        assert.deepStrictEqual(new LampaStore(dir).load(), Object.assign({}, DEFAULTS, { zoom: 125 }));
        fs.writeFileSync(file(), '[1,2]');
        assert.deepStrictEqual(new LampaStore(dir).load(), DEFAULTS);
        fs.writeFileSync(file(), JSON.stringify({ driveMode: 'allow' }));          // allow without the warning
        assert.strictEqual(new LampaStore(dir).load().driveMode, 'pause');
    });
    it('driveMode allow needs a one-time confirmation', () => {
        const s = new LampaStore(dir);
        s.load();
        assert.deepStrictEqual(s.setDriveMode('allow'), { ok: false, needsConfirm: true });
        assert.strictEqual(s.set('driveMode', 'allow'), false);
        assert.strictEqual(s.get('driveMode'), 'pause');
        assert.deepStrictEqual(s.setDriveMode('allow', true), { ok: true, needsConfirm: false });
        assert.deepStrictEqual([s.get('driveMode'), s.get('allowWarned')], ['allow', true]);
        assert.deepStrictEqual(s.setDriveMode('audio'), { ok: true, needsConfirm: false });
        assert.deepStrictEqual(s.setDriveMode('allow'), { ok: true, needsConfirm: false });   // warned before
        assert.deepStrictEqual(s.setDriveMode('bogus'), { ok: false, needsConfirm: false });
        assert.deepStrictEqual(new LampaStore(dir).load(), Object.assign({}, DEFAULTS, { driveMode: 'allow', allowWarned: true }));
    });
    it('reset() writes the defaults; a stale .partial is replaced', () => {
        const s = new LampaStore(dir);
        s.load();
        s.set('zoom', 125);
        fs.writeFileSync(file() + '.partial', 'junk');
        s.reset();
        assert.deepStrictEqual(new LampaStore(dir).load(), DEFAULTS);
        assert.ok(!fs.existsSync(file() + '.partial'));
    });
    it('a failed write keeps the old state and throws', () => {
        const s = new LampaStore(path.join(dir, 'missing-subdir'));
        s.load();
        assert.throws(() => s.set('zoom', 125));
        assert.strictEqual(s.get('zoom'), 100);
        assert.throws(() => new LampaStore());
    });
});
