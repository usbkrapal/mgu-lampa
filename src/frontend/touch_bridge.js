'use strict';
// touch_bridge.js - touchscreen -> Lampa page (tap / drag-scroll).
// Adapted from the touch code of mgu-browser apps/mgu_browser/chromium_frontend.js
// (MIT, Copyright (c) 2026 Leon Pllana and contributors; see THIRD_PARTY_NOTICES.md).
//
//   const touch = TouchBridge.install(ctx.display, {
//       active:   () => mode === 'lampa' && !!frame,   // the page takes touches now
//       page:     () => ({x, y, w, h}),                 // where the page image is drawn (logical px)
//       viewport: () => ({width, height}),              // CSS viewport of the page
//       token:    () => url + '|' + generation,         // a change aborts a running gesture
//       tap:      (x, y) => client.tap(x, y),           // CSS px
//       scroll:   (dy, {x, y, deltaX}) => client.scroll(dy, opts),
//       onTouch:  () => {}                              // optional: activity hook
//   });
//   touch.reset(); touch.uninstall();
// Touches on a shell target (display.pageTargets, e.g. an overlay button) and everything
// outside the page rectangle go to the kit unchanged. Phases: 1 down, 2 move, 3 up.
// A move of more than 12 logical px turns the gesture into a drag (scroll); otherwise
// the release taps at the release point.

const DRAG_PX = 12;

class TouchBridge {
    constructor(opts) {
        this.o = opts || {};
        this.finger = null;
    }
    _call(name, a, b) {
        const fn = this.o[name];
        if (typeof fn !== 'function') return undefined;
        try {
            const r = fn(a, b);
            if (r && typeof r.catch === 'function') r.catch(() => {});
            return r;
        } catch (e) { return undefined; }
    }
    _inside(r, x, y) { return !!r && x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h; }
    _point(page, view, x, y) { return { x: (x - page.x) * view.width / page.w, y: (y - page.y) * view.height / page.h }; }
    reset() { this.finger = null; }
    // Returns true when the touch was consumed (the kit must not see it).
    handle(phase, x, y, targets) {
        const page = this._call('page'), view = this._call('viewport');
        const ok = !!(page && view && page.w > 0 && page.h > 0 && view.width > 0 && view.height > 0);
        if (phase === 1) {
            this.finger = null;
            const onTarget = (targets || []).some(t => t && !t.controllerOnly && x >= t.x && x < t.x + t.w && y >= t.y && y < t.y + t.h);
            if (onTarget || !ok || this._call('active') !== true || !this._inside(page, x, y)) return false;
            this.finger = { x: x, y: y, lastX: x, lastY: y, drag: false, token: this._call('token'), width: view.width, height: view.height };
            this._call('onTouch');
            return true;
        }
        const f = this.finger;
        if (!f) return false;
        if (!ok || this._call('active') !== true || f.token !== this._call('token') || f.width !== view.width || f.height !== view.height) {
            this.finger = null;
            return true;
        }
        if (phase === 2) {
            if (Math.abs(y - f.y) > DRAG_PX || Math.abs(x - f.x) > DRAG_PX) f.drag = true;
            if (f.drag) {
                const opts = Object.assign(this._point(page, view, f.x, f.y), { deltaX: (f.lastX - x) * view.width / page.w });
                const dy = (f.lastY - y) * view.height / page.h;
                if (dy || opts.deltaX) this._call('scroll', dy, opts);
            }
            f.lastX = x;
            f.lastY = y;
            return true;
        }
        if (phase === 3) {
            this.finger = null;
            if (!f.drag) {
                const p = this._point(page, view, x, y);
                this._call('tap', p.x, p.y);
            }
            return true;
        }
        return true;
    }
    static install(display, opts) {
        const bridge = new TouchBridge(opts);
        if (!display || typeof display._touch !== 'function') {
            bridge.uninstall = () => {};
            return bridge;
        }
        const original = display._touch;
        const wrapped = function (phase, x, y) {
            if (bridge.handle(phase, x, y, this.pageTargets)) return;
            return original.call(this, phase, x, y);
        };
        display._touch = wrapped;
        bridge.uninstall = () => { if (display._touch === wrapped) display._touch = original; bridge.reset(); };
        return bridge;
    }
}

TouchBridge.DRAG_PX = DRAG_PX;
module.exports = TouchBridge;
