'use strict';
// Single source of the runtime identity (src/shared/identity.json). The tool
// package ships it as files/shared/identity.json; the repository keeps it in
// src/shared/. Values are validated once here so every root-side module can
// build paths and patterns from them without re-checking.
// Derived from pllanaio/mgu-browser runtime/* (MIT), see THIRD_PARTY_NOTICES.md.
const fs = require('fs'), path = require('path');

const CANDIDATES = [
    path.join(__dirname, '../shared/identity.json'),      // installed tool layout
    path.join(__dirname, '../src/shared/identity.json')   // repository layout
];

function validate(id) {
    if (!id || typeof id !== 'object') throw new Error('Invalid runtime identity');
    // appId becomes part of a RegExp and of file names: keep it to a strict charset.
    if (typeof id.appId !== 'string' || !/^[a-z][a-z0-9_]{0,31}$/.test(id.appId)) throw new Error('Invalid identity appId');
    if (typeof id.toolId !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(id.toolId)) throw new Error('Invalid identity toolId');
    if (!Number.isInteger(id.serviceUid) || id.serviceUid < 1000 || id.serviceUid > 12200) throw new Error('Invalid identity serviceUid');
    const abs = ['root', 'backendSocket', 'wifiSocket', 'statusFile', 'engineCurrent', 'enginePrefix', 'uidsTxt'];
    for (const key of abs) {
        const v = id[key];
        if (typeof v !== 'string' || v[0] !== '/' || v.indexOf('..') >= 0 || /[^A-Za-z0-9_./-]/.test(v) || v.length > 200) throw new Error('Invalid identity path ' + key);
    }
    if (id.root !== '/var/opt/' + id.toolId) throw new Error('Identity root must be /var/opt/<toolId>');
    if (id.backendSocket.indexOf(id.root + '/data/') !== 0) throw new Error('Backend socket must live in <root>/data');
    if (!/\/$/.test(id.enginePrefix)) throw new Error('Engine prefix must end with /');
    return id;
}

function load(file) {
    const list = file ? [file] : CANDIDATES;
    let lastError = null;
    for (const name of list) {
        let text;
        try { text = fs.readFileSync(name, 'utf8'); } catch (e) { lastError = e; continue; }
        if (Buffer.byteLength(text) > 16384) throw new Error('Oversized runtime identity');
        return validate(JSON.parse(text));
    }
    throw new Error('Runtime identity missing' + (lastError ? ': ' + lastError.code : ''));
}

function escapeRegExp(text) { return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

let cached = null;
module.exports = function identity() { if (!cached) cached = load(); return cached; };
module.exports.load = load;
module.exports.validate = validate;
module.exports.escapeRegExp = escapeRegExp;
