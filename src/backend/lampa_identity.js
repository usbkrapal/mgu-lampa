'use strict';
// Single place where the backend learns its identity and on-device paths.
// identity.json is copied flat next to the backend files in the tool package
// (files/backend/identity.json); in the repository it lives in src/shared/.
// The same rule applies to the shared ipc_protocol.js (see requireShared).
const fs = require('fs'), path = require('path');

const SHARED_DIRS = [__dirname, path.join(__dirname, '..', 'shared')];

function sharedFile(name) {
    for (const dir of SHARED_DIRS) {
        const file = path.join(dir, name);
        if (fs.existsSync(file)) return file;
    }
    throw new Error(name + ' not found next to the backend or in src/shared');
}

function requireShared(name) {
    return require(sharedFile(/\.(js|json|node)$/.test(name) ? name : name + '.js'));
}

function load() {
    const id = JSON.parse(fs.readFileSync(sharedFile('identity.json'), 'utf8'));
    for (const key of ['appId', 'toolId', 'root', 'backendSocket', 'wifiSocket', 'home', 'mirror']) {
        if (typeof id[key] !== 'string' || !id[key]) throw new Error('identity.json: ' + key + ' missing');
    }
    if (!Number.isInteger(id.serviceUid)) throw new Error('identity.json: serviceUid missing');
    return id;
}

// Every on-device path the backend touches, derived from identity.root.
function paths(id) {
    const root = id.root.replace(/\/+$/, ''), data = root + '/data';
    return {
        root: root,
        data: data,
        socket: id.backendSocket,
        wifiSocket: id.wifiSocket,
        protectedData: data + '/protected',
        binary: root + '/current/lampa-browser-launch',
        audioBridge: root + '/current/lampa-audio-bridge',
        profileRoot: root + '/work/profiles',
        fileRoot: data + '/files',
        cdmConfig: root + '/cdm.json',
        serviceState: data + '/service-state.json',
        renderPerformance: data + '/render-performance.json',
        pageDiagnostic: data + '/page-diagnostic.json',
        engineDiagnostic: data + '/engine-diagnostic.log',
        networkProbe: data + '/network-status.json',
        // Written by the root Wi-Fi broker (network/uplink_adapter.js syncLease).
        uplinkStatus: root + '/network-status.json'
    };
}

// The two Lampa servers the backend may open (DECISIONS #9).
function sites(id) {
    return [id.home, id.mirror].map(function (address) {
        const u = new (require('url').URL)(address);
        return { origin: u.origin, host: u.hostname, path: u.pathname || '/' };
    });
}

let cached = null;
function identity() { if (!cached) cached = load(); return cached; }

module.exports = {
    identity: identity,
    paths: function (id) { return paths(id || identity()); },
    sites: function (id) { return sites(id || identity()); },
    requireShared: requireShared,
    sharedFile: sharedFile
};
