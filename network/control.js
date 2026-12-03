'use strict';
// Narrow root Wi-Fi broker (mgu-lampa-wifi.service). Fork of
// pllanaio/mgu-browser network/control.js (MIT). Changes: socket path and peer
// UID from identity.json, ops "forget" and "capabilities", strict request
// shape, socket created 0600 and only then opened to root:<serviceUid> 0660,
// bounded concurrent connections, fixed English error texts.
// No shell, arbitrary paths, command strings or credential replies.
const fs = require('fs'), net = require('net'), path = require('path');

const MAX_REQUEST = 4096, MAX_CONNECTIONS = 8;
const OPS = { status: 3000, capabilities: 3000, scan: 24000, connect: 11000, reconnect: 11000, forget: 11000 };
const MSG = { bad: 'Invalid Wi-Fi request', unknown: 'Unknown Wi-Fi operation' };

function clean(text) { return String(text || MSG.bad).replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 256); }

// Validates a parsed request against the fixed operation table. Returns
// {op, ssid?, password?}; anything else throws. Unknown fields are ignored.
function parse(buffer) {
    let m;
    try { m = JSON.parse(buffer); } catch (e) { throw new Error(MSG.bad); }
    if (!m || typeof m !== 'object' || Array.isArray(m) || typeof m.op !== 'string') throw new Error(MSG.bad);
    if (!Object.prototype.hasOwnProperty.call(OPS, m.op)) { m.password = null; throw new Error(MSG.unknown); }
    const out = { op: m.op };
    if (m.op === 'connect' || m.op === 'forget') {
        if (typeof m.ssid !== 'string') throw new Error(MSG.bad);
        out.ssid = m.ssid;
    }
    if (m.op === 'connect') {
        if (m.password !== undefined && m.password !== null && typeof m.password !== 'string') { m.password = null; throw new Error(MSG.bad); }
        out.password = m.password === undefined ? null : m.password;
    }
    m.password = null;
    return out;
}

function dispatch(adapter, message) {
    switch (message.op) {
        case 'status': return adapter.status();
        case 'capabilities': return adapter.capabilities();
        case 'scan': return adapter.scan();
        case 'connect': { const p = message.password; message.password = null; return adapter.connect(message.ssid, p); }
        case 'reconnect': return adapter.reconnect();
        case 'forget': return adapter.forget(message.ssid);
    }
    throw new Error(MSG.unknown);
}

function serve(options) {
    const adapter = options.adapter;
    const server = net.createServer(socket => {
        try { if (options.peerUid(socket._handle.fd) !== options.uid) { socket.destroy(); return; } } catch (e) { socket.destroy(); return; }
        let buffer = '', used = false;
        socket.setTimeout(3000, () => socket.destroy());
        socket.on('error', () => {});
        socket.on('data', chunk => {
            if (used) return;
            buffer += chunk.toString('utf8');
            if (Buffer.byteLength(buffer) > MAX_REQUEST) { buffer = ''; socket.destroy(); return; }
            if (buffer.indexOf('\n') < 0) return;
            used = true;
            let message = null;
            const text = buffer.slice(0, buffer.indexOf('\n')); buffer = '';   // first line only; the rest is ignored
            Promise.resolve().then(() => {
                message = parse(text);
                socket.setTimeout(OPS[message.op], () => socket.destroy());
                return dispatch(adapter, message);
            }).then(result => {
                if (message) message.password = null;
                socket.end(JSON.stringify({ result }) + '\n');
            }, e => {
                if (message) message.password = null;
                socket.end(JSON.stringify({ error: clean(e && e.message) }) + '\n');
            });
        });
    });
    server.maxConnections = MAX_CONNECTIONS;
    // The socket is created 0600 (umask) and widened to 0660 only after its
    // group is set, so there is no window in which another group can connect.
    const previous = process.umask(0o177);
    try { server.listen(options.socket, opened); } finally { process.umask(previous); }
    function opened() {
        try {
            if (options.group !== undefined) fs.chownSync(options.socket, process.getuid(), options.group);
            fs.chmodSync(options.socket, 0o660);
        } catch (e) { server.close(); server.emit('error', e); }
    }
    return server;
}
module.exports = serve;
module.exports.parse = parse;
module.exports.dispatch = dispatch;
module.exports.OPS = OPS;

// Socket folder from systemd RuntimeDirectory=: must be root-owned, not writable by others.
function checkRuntimeDirectory(dir) {
    const st = fs.lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== 0 || (st.mode & 0o022)) throw new Error('Unsafe broker socket directory');
}

// A native module loaded into this root process must be a root-owned regular
// file, not group/world-writable, inside the tool's versioned install tree.
function trustedModule(file, root, io) {
    io = io || fs;
    const real = io.realpathSync(file), st = io.lstatSync(real);
    if (real.indexOf(root + '/versions/') !== 0 || !st.isFile() || st.uid !== 0 || (st.mode & 0o022)) throw new Error('Untrusted native module');
    return real;
}
module.exports.trustedModule = trustedModule;

if (require.main === module) {
    if (process.getuid() !== 0) throw new Error('Root Wi-Fi broker required');
    const ID = require('../runtime/identity')();
    const setup = require('../runtime/setup');
    const launch = () => {
        let ident;
        try { ident = setup.prepare(); } catch (e) { console.error('Wi-Fi broker setup: ' + e.message); setTimeout(launch, 15000); return; }
        if (!ident.ready) { setTimeout(launch, 5000); return; }
        start(ident);
    };
    const start = ident => {
        const Adapter = require('./uplink_adapter');
        const adapter = new Adapter(ID.root + '/network', { group: ident.appUid });
        const peer = require(trustedModule(ID.root + '/current/backend/peer_uid.node', ID.root));
        const socket = ID.wifiSocket;
        checkRuntimeDirectory(path.dirname(socket));
        try { fs.unlinkSync(socket); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        const server = serve({ adapter, socket, uid: ident.serviceUid, group: ident.serviceUid, peerUid: fd => peer.peerUid(fd) });
        server.on('error', e => { console.error('Wi-Fi broker: ' + e.message); process.exit(1); });
        for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { adapter.close(); server.close(() => process.exit(0)); });
    };
    launch();
}
