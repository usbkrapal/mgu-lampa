'use strict';
// drive_gate.js - video while driving (DECISIONS #3). Pure.
//   decide({driveMode, parked:{known, moving, grace?}, media:{playing, player?}})
//     -> {cover, pause, mute:false, reason}
// driveMode: 'pause' (default; pause playback and cover the picture), 'audio' (cover the
// picture, audio continues), 'allow' (no restriction, speed not checked). Anything else is
// treated as 'pause'. In 'pause'/'audio' a speed unknown for more than 5 s counts as moving
// (parked.js sets grace while the first 5 s without a sample run). Browsing the catalogue
// is always allowed: the gate covers only while a video plays or Lampa's player is open.
// reason: 'allow' | 'idle' | 'parked' | 'moving' | 'unknown-speed'.
//
// DriveGate adds the edge logic the frontend needs: update() returns the decision plus
// pauseNow (send mediaAction('pause') now): on the rising edge of pause, then again every
// retryMs while the video still plays.

const MODES = ['pause', 'audio', 'allow'];

function mode(m) { return MODES.indexOf(m) >= 0 ? m : 'pause'; }

function decide(input) {
    input = input || {};
    const m = mode(input.driveMode);
    const parked = input.parked || {};
    const media = input.media || {};
    const playing = media.playing === true;
    const active = playing || media.player === true;
    if (m === 'allow') return { cover: false, pause: false, mute: false, reason: 'allow' };
    if (!active) return { cover: false, pause: false, mute: false, reason: 'idle' };
    let reason;
    if (parked.known === true) reason = parked.moving === true ? 'moving' : 'parked';
    else reason = parked.grace === true ? 'parked' : 'unknown-speed';
    if (reason === 'parked') return { cover: false, pause: false, mute: false, reason: reason };
    return { cover: true, pause: m === 'pause' && playing, mute: false, reason: reason };
}

class DriveGate {
    constructor(opts) {
        opts = opts || {};
        this.now = typeof opts.now === 'function' ? opts.now : Date.now;
        this.retryMs = opts.retryMs > 0 ? opts.retryMs : 1500;
        this.lastPause = null;
        this.decision = decide({});
    }
    update(input) {
        const d = decide(input);
        const t = this.now();
        let pauseNow = false;
        if (d.pause) {
            if (this.lastPause === null || t - this.lastPause >= this.retryMs) { pauseNow = true; this.lastPause = t; }
        } else this.lastPause = null;
        this.decision = d;
        return Object.assign({ pauseNow: pauseNow }, d);
    }
}

module.exports = { decide: decide, DriveGate: DriveGate, MODES: MODES, mode: mode };
