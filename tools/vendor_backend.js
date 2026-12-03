#!/usr/bin/env node
'use strict';
// Computes the require() closure of mgu-browser's backend/server.js over its
// src/ directory and copies every module VERBATIM into src/backend/.
// Writes src/backend/VENDOR.json {upstream, commit, files:{name:sha256},
// sources:{name:upstreamPath}, forked:{name:reason}, shared:[...], excluded:[...],
// native:[...]}. Names in shared[] live in src/shared/ instead of src/backend/.
//
// Files listed in "forked" are never overwritten (the fork owns them); their
// upstream hash is still recorded in files{}.
//
// Usage: node tools/vendor_backend.js <path-to-mgu-browser-checkout> [--dry-run]
const fs = require('fs'), path = require('path'), crypto = require('crypto'), cp = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DEST = path.join(ROOT, 'src', 'backend');
const UPSTREAM = 'pllanaio/mgu-browser';
// No phone remote in v1 (ARCHITECTURE §2). server.js requires remote_control;
// the backend fork of server.js drops that require.
const EXCLUDED = ['remote_control.js', 'remote_features.js', 'remote_page.js', 'qr_code.js'];
// Modules that live in src/shared/ (copied into both the app and the tool,
// ARCHITECTURE §2) instead of src/backend/. Still verbatim and hash-checked.
const SHARED = ['ipc_protocol.js'];
const SHARED_DIR = path.join(ROOT, 'src', 'shared');
// Frontend modules copied VERBATIM into src/frontend/ (ARCHITECTURE §2).
// They require only ./kit/* (record, display, renderd), which the build stages.
const FRONTEND = ['native_image_bridge.js', 'browser_layout.js', 'visibility_gate.js', 'browser_shutdown.js', 'browser_vehicle_audio.js'];
const FRONT_DEST = path.join(ROOT, 'src', 'frontend');
const REQUIRE = /require\(\s*(['"])([^'"]+)\1\s*\)/g;

function sha256(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }

function closure(bDir) {
    const src = path.join(bDir, 'src');
    const entry = path.join(bDir, 'backend', 'server.js');
    const seen = new Map(); // name -> upstream relative path
    const native = new Set(), excludedHits = [], dynamic = [];
    const queue = [{ name: 'server.js', file: entry }];
    while (queue.length) {
        const item = queue.shift();
        if (seen.has(item.name)) continue;
        seen.set(item.name, path.relative(bDir, item.file));
        const text = fs.readFileSync(item.file, 'utf8');
        let m;
        REQUIRE.lastIndex = 0;
        while ((m = REQUIRE.exec(text))) {
            const spec = m[2];
            if (!spec.startsWith('./') && !spec.startsWith('../')) continue; // builtin
            if (spec.startsWith('../') || spec.indexOf('/', 2) >= 0) {
                dynamic.push(item.name + ' -> ' + spec);
                continue;
            }
            const base = spec.slice(2);
            if (base.endsWith('.node')) { native.add(base); continue; }
            const name = base.endsWith('.js') ? base : base + '.js';
            if (EXCLUDED.indexOf(name) >= 0) { excludedHits.push(item.name + ' -> ' + name); continue; }
            const file = path.join(src, name);
            if (!fs.existsSync(file)) throw new Error('unresolved require ' + spec + ' in ' + item.name);
            queue.push({ name: name, file: file });
        }
        if (/require\(\s*[^'"\s)]/.test(text)) dynamic.push(item.name + ' -> non-literal require()');
    }
    return { seen: seen, native: Array.from(native).sort(), excludedHits: excludedHits, dynamic: dynamic };
}

function vendorFrontend(bDir, commit, dry) {
    const vendorFile = path.join(FRONT_DEST, 'VENDOR.json');
    let previous = null;
    try { previous = JSON.parse(fs.readFileSync(vendorFile, 'utf8')); } catch (e) { previous = null; }
    const forked = previous && previous.forked && typeof previous.forked === 'object' ? previous.forked : {};
    const files = {}, sources = {}, extra = [];
    if (!dry && !fs.existsSync(FRONT_DEST)) fs.mkdirSync(FRONT_DEST);
    for (const name of FRONTEND) {
        const from = path.join(bDir, 'src', name);
        files[name] = sha256(from);
        sources[name] = 'src/' + name;
        const text = fs.readFileSync(from, 'utf8');
        let m;
        REQUIRE.lastIndex = 0;
        while ((m = REQUIRE.exec(text))) if (m[2].startsWith('./') && !m[2].startsWith('./kit/')) extra.push(name + ' -> ' + m[2]);
        if (!dry && !Object.prototype.hasOwnProperty.call(forked, name)) fs.copyFileSync(from, path.join(FRONT_DEST, name));
    }
    const doc = { upstream: UPSTREAM, commit: commit, license: 'MIT, Copyright (c) 2026 Leon Pllana and contributors (see THIRD_PARTY_NOTICES.md)', files: files, sources: sources, forked: forked };
    if (!dry) fs.writeFileSync(vendorFile, JSON.stringify(doc, null, 2) + '\n');
    console.log('frontend vendored ' + FRONTEND.length + ' files: ' + FRONTEND.join(', '));
    if (extra.length) console.log('WARNING frontend files require non-kit modules: ' + extra.join('; '));
}

function main() {
    const args = process.argv.slice(2);
    const dry = args.indexOf('--dry-run') >= 0;
    const bDir = path.resolve(args.filter(a => a !== '--dry-run')[0] || process.env.MGU_BROWSER_SRC || '');
    if (!fs.existsSync(path.join(bDir, 'backend', 'server.js'))) {
        console.error('usage: node tools/vendor_backend.js <mgu-browser checkout>');
        process.exit(2);
    }
    const commit = cp.execFileSync('git', ['-C', bDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const result = closure(bDir);
    const vendorFile = path.join(DEST, 'VENDOR.json');
    let previous = null;
    try { previous = JSON.parse(fs.readFileSync(vendorFile, 'utf8')); } catch (e) { previous = null; }
    const forked = previous && previous.forked && typeof previous.forked === 'object' ? previous.forked : {};
    const names = Array.from(result.seen.keys()).sort();
    const files = {}, sources = {};
    if (!dry && !fs.existsSync(DEST)) fs.mkdirSync(DEST);
    for (const name of names) {
        const from = path.join(bDir, result.seen.get(name));
        files[name] = sha256(from);
        sources[name] = result.seen.get(name);
        if (SHARED.indexOf(name) >= 0) sources[name] += ' -> src/shared/' + name;
        if (dry || Object.prototype.hasOwnProperty.call(forked, name)) continue;
        if (SHARED.indexOf(name) >= 0) {
            fs.copyFileSync(from, path.join(SHARED_DIR, name));
            try { fs.unlinkSync(path.join(DEST, name)); } catch (e) { /* not there */ }
            continue;
        }
        fs.copyFileSync(from, path.join(DEST, name));
    }
    const doc = {
        upstream: UPSTREAM,
        commit: commit,
        license: 'MIT, Copyright (c) 2026 Leon Pllana and contributors (see THIRD_PARTY_NOTICES.md)',
        files: files,
        sources: sources,
        forked: forked,
        shared: SHARED.slice(),
        excluded: EXCLUDED.slice(),
        native: result.native
    };
    if (!dry) fs.writeFileSync(vendorFile, JSON.stringify(doc, null, 2) + '\n');
    vendorFrontend(bDir, commit, dry);
    console.log('upstream ' + UPSTREAM + ' @ ' + commit);
    console.log('vendored ' + names.length + ' files: ' + names.join(', '));
    if (Object.keys(forked).length) console.log('kept forked: ' + Object.keys(forked).join(', '));
    if (result.native.length) console.log('native addons (built in release/native_build.py, not copied): ' + result.native.join(', '));
    if (result.excludedHits.length) console.log('NOTE excluded modules still required by: ' + result.excludedHits.join('; '));
    if (result.dynamic.length) console.log('WARNING unresolved/dynamic requires: ' + result.dynamic.join('; '));
}

if (require.main === module) main();
module.exports = { closure: closure, EXCLUDED: EXCLUDED, SHARED: SHARED, FRONTEND: FRONTEND };
