#!/usr/bin/env node
'use strict';
// Verifies src/backend/VENDOR.json and src/frontend/VENDOR.json:
// - every vendored file exists and matches its recorded upstream sha256,
//   unless it is listed in "forked" with a non-empty reason;
// - every "forked" entry names a vendored file;
// - names in "shared" are checked in src/shared/ instead.
// With --upstream <mgu-browser checkout> it also re-hashes the upstream files
// and checks the recorded commit.
// Usage: node tools/vendor_check.js [--upstream DIR]
const fs = require('fs'), path = require('path'), crypto = require('crypto'), cp = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const MANIFESTS = ['src/backend', 'src/frontend'];

function sha256(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }

function checkManifest(root, dir, upstream) {
    const errors = [], notes = [];
    const base = path.join(root, dir);
    const file = path.join(base, 'VENDOR.json');
    let doc;
    try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return { errors: [dir + '/VENDOR.json unreadable: ' + e.message], notes: notes, checked: 0 }; }
    if (!doc || typeof doc.files !== 'object' || !doc.files) return { errors: [dir + '/VENDOR.json has no files{}'], notes: notes, checked: 0 };
    if (typeof doc.upstream !== 'string' || !/^[0-9a-f]{40}$/.test(String(doc.commit))) errors.push(dir + '/VENDOR.json needs upstream and a 40-hex commit');
    const forked = doc.forked && typeof doc.forked === 'object' ? doc.forked : {};
    const shared = Array.isArray(doc.shared) ? doc.shared : [];
    let checked = 0;
    for (const name of Object.keys(forked)) {
        if (!Object.prototype.hasOwnProperty.call(doc.files, name)) errors.push(dir + ': forked ' + name + ' is not a vendored file');
        if (typeof forked[name] !== 'string' || !forked[name].trim()) errors.push(dir + ': forked ' + name + ' needs a reason');
    }
    for (const name of Object.keys(doc.files)) {
        if (name !== path.basename(name)) { errors.push(dir + ': bad file name ' + name); continue; }
        const local = path.join(shared.indexOf(name) >= 0 ? path.join(root, 'src', 'shared') : base, name);
        if (!fs.existsSync(local)) { errors.push(path.relative(root, local) + ' missing'); continue; }
        checked++;
        if (Object.prototype.hasOwnProperty.call(forked, name)) {
            if (sha256(local) === doc.files[name]) notes.push(path.relative(root, local) + ' is listed as forked but is still identical to upstream');
            continue;
        }
        if (sha256(local) !== doc.files[name]) errors.push(path.relative(root, local) + ' differs from upstream ' + doc.commit.slice(0, 7) + ' (list it in forked{} with a reason, or restore it)');
    }
    if (upstream) {
        let head = '';
        try { head = cp.execFileSync('git', ['-C', upstream, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch (e) { head = ''; }
        if (head !== doc.commit) errors.push(dir + ': upstream checkout is at ' + (head || '?') + ', VENDOR.json pins ' + doc.commit);
        const sources = doc.sources || {};
        for (const name of Object.keys(doc.files)) {
            const rel = String(sources[name] || ('src/' + name)).split(' -> ')[0];
            const up = path.join(upstream, rel);
            if (!fs.existsSync(up)) errors.push('upstream ' + rel + ' missing');
            else if (sha256(up) !== doc.files[name]) errors.push('upstream ' + rel + ' hash differs from VENDOR.json');
        }
    }
    return { errors: errors, notes: notes, checked: checked };
}

function check(root, upstream) {
    root = root || ROOT;
    const out = { errors: [], notes: [], checked: 0 };
    for (const dir of MANIFESTS) {
        const r = checkManifest(root, dir, upstream);
        out.errors = out.errors.concat(r.errors);
        out.notes = out.notes.concat(r.notes);
        out.checked += r.checked;
    }
    return out;
}

if (require.main === module) {
    const args = process.argv.slice(2), at = args.indexOf('--upstream');
    const r = check(ROOT, at >= 0 ? path.resolve(args[at + 1] || '') : null);
    for (const n of r.notes) console.log('note: ' + n);
    for (const e of r.errors) console.error('error: ' + e);
    console.log(r.errors.length ? 'vendor check FAILED' : 'vendor check ok (' + r.checked + ' files)');
    process.exit(r.errors.length ? 1 : 0);
}
module.exports = { check: check, checkManifest: checkManifest };
