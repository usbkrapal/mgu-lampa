'use strict';
// Temporary folders for tests (Node 8: no fs.rmSync / recursive rmdir).
const fs = require('fs'), os = require('os'), path = require('path');

function mkdtemp(prefix) {
    // macOS: short base path so Unix socket paths stay below 104 bytes.
    const base = process.platform === 'darwin' && fs.existsSync('/tmp') ? '/tmp' : os.tmpdir();
    return fs.mkdtempSync(path.join(base, prefix));
}
function rmrf(target) {
    let st;
    try { st = fs.lstatSync(target); } catch (e) { return; }
    if (st.isDirectory()) {
        for (const name of fs.readdirSync(target)) rmrf(path.join(target, name));
        fs.rmdirSync(target);
    } else fs.unlinkSync(target);
}
module.exports = { mkdtemp, rmrf };
