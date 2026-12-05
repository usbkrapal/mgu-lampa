'use strict';
// Chromium flags our fork of browser_session.js must keep (live findings on the
// real mgu-browser-engine 0.1.0 with lampa.mx, see docs/DEVELOPMENT.md).
const fs = require('fs'), path = require('path'), assert = require('assert');
const { describe, it } = require('./run');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'backend', 'browser_session.js'), 'utf8');

describe('engine launch flags (browser_session.js)', () => {
    it('no swipe-to-go-back: touch drags must not navigate Lampa away', () => {
        assert.ok(SRC.indexOf("'--overscroll-history-navigation=0'") >= 0);
    });
    it('no back-forward cache (memory)', () => {
        assert.ok(/--disable-features=[^']*BackForwardCache/.test(SRC));
    });
    it('touch(): finger drags are CDP touch events, end/cancel carry no points', () => {
        assert.ok(/touch\(phase,x,y\)\{/.test(SRC));
        assert.ok(SRC.indexOf("'Input.dispatchTouchEvent'") >= 0);
        assert.ok(/type==='touchEnd'\|\|type==='touchCancel'\?\[\]/.test(SRC));
    });
});
