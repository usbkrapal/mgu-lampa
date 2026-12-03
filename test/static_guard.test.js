'use strict';
// Static guard (ARCHITECTURE §9): the app runs in the OAP sandbox next to the HMI. Frontend
// modules may require only fs, path, events, net, os, the kit (./kit/*) and modules shipped
// flat next to them; no child_process, http(s), eval or new Function.
// Backend: no shell:true.
const fs = require('fs'), path = require('path');
const assert = require('assert');
const { describe, it } = require('./run');

const ROOT = path.resolve(__dirname, '..');
const identity = require('../src/shared/identity.json');
const list = (dir, re) => fs.readdirSync(path.join(ROOT, dir)).filter(n => re.test(n)).sort().map(n => path.join(dir, n));
const FRONTEND = list('src/frontend', /\.js$/).concat(list('apps/' + identity.appId, /\.js$/), list('src/shared', /\.js$/));
const SHIPPED = new Set(FRONTEND.map(f => path.basename(f, '.js')).concat(['identity.json']));
const BUILTIN = ['fs', 'path', 'events', 'net', 'os'];

function requires(text) {
    const out = [], re = /require\(\s*'([^']+)'\s*\)/g;
    let m;
    while ((m = re.exec(text))) out.push(m[1]);
    return out;
}

describe('static guard: frontend modules', () => {
    FRONTEND.forEach(file => {
        it(file, () => {
            const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
            requires(text).forEach(r => {
                if (BUILTIN.indexOf(r) >= 0) return;
                if (/^\.\/kit\/[a-z_-]+$/.test(r)) return;
                if (r === '../shared/identity.json' || r === '../shared/ipc_protocol') return;    // repo layout fallback
                const name = r.replace(/^\.\//, '').replace(/\.js$/, '');
                assert.ok(/^\.\//.test(r) && SHIPPED.has(name), file + ': require(' + r + ') is not allowed in the app');
            });
            assert.ok(!/child_process|require\('https?'\)|\beval\s*\(|new Function\s*\(/.test(text), file + ': forbidden API');
        });
    });
});

describe('static guard: backend', () => {
    list('src/backend', /\.js$/).forEach(file => {
        it(file + ' spawns without a shell', () => {
            assert.ok(!/shell\s*:\s*true/.test(fs.readFileSync(path.join(ROOT, file), 'utf8')));
        });
    });
});
