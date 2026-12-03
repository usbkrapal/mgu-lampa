'use strict';
const assert = require('assert'), path = require('path');
const { describe, it } = require('./run');

describe('src/shared/identity.json', () => {
    it('matches ARCHITECTURE §0 with DECISIONS #2 (appId lampa)', () => {
        assert.deepStrictEqual(require(path.join(__dirname, '../src/shared/identity.json')), {
            appId: 'lampa',
            toolId: 'mgu-lampa',
            serviceUid: 3917,
            root: '/var/opt/mgu-lampa',
            backendSocket: '/var/opt/mgu-lampa/data/backend.sock',
            wifiSocket: '/run/mgu-lampa-wifi/control.sock',
            statusFile: '/run/mgu-lampa/status.json',
            engineCurrent: '/var/opt/mgu-browser-engine/current/engine',
            enginePrefix: '/var/opt/mgu-browser-engine/versions/',
            uidsTxt: '/var/opt/public/oap/oap_12201/security/uids.txt',
            home: 'http://lampa.mx/',
            mirror: 'https://yumata.github.io/lampa/'
        });
    });
});
