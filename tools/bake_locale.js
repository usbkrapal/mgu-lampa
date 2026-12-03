#!/usr/bin/env node
'use strict';
// Bakes src/frontend/locale_keys_models.json into the MODELS block of
// src/frontend/lampa_locale.js (the json is not shipped to the car).
//   node tools/bake_locale.js           rewrite the block
//   node tools/bake_locale.js --check   exit 1 when the block is out of date
const fs = require('fs'), path = require('path');

const FE = path.join(__dirname, '..', 'src', 'frontend');
const JSON_FILE = path.join(FE, 'locale_keys_models.json'), JS_FILE = path.join(FE, 'lampa_locale.js');
const BEGIN = 'const MODELS = {\n', END = '\n};\n// END locale_keys_models';

function block(table) {
    return Object.keys(table).sort().map(k => '    ' + JSON.stringify(k) + ': ' + JSON.stringify(table[k])).join(',\n');
}

function baked(src) {
    const a = src.indexOf(BEGIN), b = src.indexOf(END);
    if (a < 0 || b < a) throw new Error('MODELS block not found in lampa_locale.js');
    return { a: a + BEGIN.length, b: b };
}

function render() {
    const src = fs.readFileSync(JS_FILE, 'utf8'), at = baked(src);
    return src.slice(0, at.a) + block(JSON.parse(fs.readFileSync(JSON_FILE, 'utf8'))) + src.slice(at.b);
}

if (require.main === module) {
    const next = render(), now = fs.readFileSync(JS_FILE, 'utf8');
    if (process.argv.indexOf('--check') >= 0) {
        if (next !== now) { console.error('lampa_locale.js MODELS is out of date: node tools/bake_locale.js'); process.exit(1); }
        console.log('lampa_locale.js MODELS is up to date');
    } else if (next !== now) { fs.writeFileSync(JS_FILE, next); console.log('baked ' + path.relative(process.cwd(), JS_FILE)); }
    else console.log('lampa_locale.js MODELS already up to date');
}

module.exports = { render: render, block: block };
