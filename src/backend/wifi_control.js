'use strict';
// Client for the root Wi-Fi broker (network/control.js), one request per
// connection, JSON line in, JSON line {result}|{error} out.
// Fork of mgu-browser src/wifi_control.js (MIT): socket path from
// identity.json, op 'forget' and 'capabilities', English error texts (the
// frontend localises), optional socket override for tests and the laptop.
const net = require('net');

const OPS = ['status', 'scan', 'connect', 'reconnect', 'forget', 'capabilities'];
const TIMEOUTS = { scan: 25000, connect: 12000, reconnect: 12000, forget: 12000 };

function defaultSocket() {
    try { return require('./lampa_identity').identity().wifiSocket; } catch (e) { return '/run/mgu-lampa-wifi/control.sock'; }
}

function create(socketPath, options) {
    const target = socketPath || defaultSocket(), o = options || {};
    return function request(message) {
        return new Promise((resolve, reject) => {
            if (!message || OPS.indexOf(message.op) < 0) { reject(new Error('Unknown Wi-Fi operation')); return; }
            if ((message.op === 'connect' || message.op === 'forget') && (typeof message.ssid !== 'string' || !message.ssid || Buffer.byteLength(message.ssid, 'utf8') > 32)) {
                message.password = null; reject(new Error('Invalid network name')); return;
            }
            const socket = net.createConnection(target);
            let text = '', done = false;
            const finish = (err, value) => { if (done) return; done = true; clearTimeout(timer); message.password = null; socket.destroy(); if (err) reject(err); else resolve(value); };
            const timer = setTimeout(() => finish(new Error('Wi-Fi service does not respond')), (o.timeouts && o.timeouts[message.op]) || TIMEOUTS[message.op] || 4000);
            socket.on('error', () => finish(new Error('Wi-Fi service is not installed or not running')));
            socket.on('connect', () => { socket.write(JSON.stringify(message) + '\n'); message.password = null; });
            socket.on('data', chunk => {
                text += chunk.toString('utf8');
                if (text.length > 8192) return finish(new Error('Invalid Wi-Fi reply'));
                if (text.indexOf('\n') >= 0) {
                    let r;
                    try { r = JSON.parse(text); } catch (e) { return finish(new Error('Invalid Wi-Fi reply')); }
                    if (!r || typeof r !== 'object') return finish(new Error('Invalid Wi-Fi reply'));
                    finish(r.error ? new Error(String(r.error).slice(0, 300)) : null, r.result);
                }
            });
            socket.on('end', () => { if (!done) finish(new Error('Wi-Fi service closed the request')); });
        });
    };
}

const request = create(null);
request.create = create;
request.OPS = OPS;
module.exports = request;
