'use strict';
// parked.js - vehicle speed watcher for the video driving gate (ARCHITECTURE §6, DECISIONS #3).
//   const parked = Parked.watch(ctx, log);   // subscribes Vehicle2.statusCarSpeed2
//   parked.state()  -> {known, moving, speed, grace}
// speed = speedVehicleCentreOfGravity / 64 km/h; 65535 (or anything not a finite number) is
// invalid. `known` = a valid sample within the last 5 s. `moving` = known && speed >= 3 km/h.
// `grace` = no sample has arrived yet and the watcher started less than 5 s ago; once it ends,
// a missing speed is "unknown for more than 5 s" and drive_gate.js treats it as moving.
// Needs "de.bmw.infotainment.vehicle.Vehicle2": {"statusCarSpeed2": "rs"} in app.json "signals".

const IFACE = 'de.bmw.infotainment.vehicle.Vehicle2';
const THRESHOLD_KMH = 3;
const STALE_MS = 5000;
const INVALID = 65535;
const SCALE = 1 / 64;

class Parked {
    constructor(opts) {
        opts = opts || {};
        this.now = typeof opts.now === 'function' ? opts.now : Date.now;
        this.staleMs = opts.staleMs > 0 ? opts.staleMs : STALE_MS;
        this.threshold = typeof opts.thresholdKmh === 'number' ? opts.thresholdKmh : THRESHOLD_KMH;
        this.started = this.now();
        this.speed = null;
        this.at = null;            // time of the last valid sample
        this.samples = 0;
    }
    // Raw statusCarSpeed2 struct (or a bare raw number). Returns true when it was valid.
    feed(v) {
        const raw = v && typeof v === 'object' ? v.speedVehicleCentreOfGravity : v;
        const n = typeof raw === 'string' && /^[0-9]+$/.test(raw) ? Number(raw) : raw;
        if (typeof n !== 'number' || !isFinite(n) || n < 0 || n === INVALID) return false;
        this.speed = n * SCALE;
        this.at = this.now();
        this.samples++;
        return true;
    }
    // Speed already in km/h (emulator / tests).
    setKmh(kmh) {
        if (typeof kmh !== 'number' || !isFinite(kmh) || kmh < 0) return false;
        this.speed = kmh;
        this.at = this.now();
        this.samples++;
        return true;
    }
    state() {
        const now = this.now();
        const known = this.at !== null && now - this.at <= this.staleMs;
        const grace = this.at === null && now - this.started < this.staleMs;
        return {
            known: known,
            moving: known && this.speed >= this.threshold,
            speed: known ? Math.round(this.speed * 10) / 10 : null,
            grace: grace
        };
    }
    static watch(ctx, log, opts) {
        const p = new Parked(opts);
        if (ctx && ctx.signals && typeof ctx.signals.watch === 'function') {
            let r;
            try {
                r = ctx.signals.watch(IFACE, '1', { statusCarSpeed2: v => p.feed(v) }, log, { pollMs: 2000 });
            } catch (e) {
                if (log && log.error) log.error('parked: speed watch failed', e);
            }
            if (r && typeof r.then === 'function') {
                r.then(s => { if (log && log.info) log.info('parked: speed ' + (s && s.error ? 'error: ' + s.error : 'subscribed')); },
                    e => { if (log && log.error) log.error('parked: speed watch failed', e); });
            }
        }
        return p;
    }
}

Parked.THRESHOLD_KMH = THRESHOLD_KMH;
Parked.STALE_MS = STALE_MS;
Parked.IFACE = IFACE;
module.exports = Parked;
