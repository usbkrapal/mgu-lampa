'use strict';
const { describe, it, assert } = require('./run');
const { decide, DriveGate } = require('../src/frontend/drive_gate');

const PARKED = { known: true, moving: false }, MOVING = { known: true, moving: true };
const UNKNOWN = { known: false, moving: false }, GRACE = { known: false, moving: false, grace: true };
const PLAY = { playing: true }, IDLE = { playing: false }, PLAYER = { playing: false, player: true };

describe('drive_gate.decide', () => {
    it('pause mode: pause + cover while a video plays and the car moves', () => {
        assert.deepStrictEqual(decide({ driveMode: 'pause', parked: MOVING, media: PLAY }), { cover: true, pause: true, mute: false, reason: 'moving' });
        assert.deepStrictEqual(decide({ driveMode: 'pause', parked: PARKED, media: PLAY }), { cover: false, pause: false, mute: false, reason: 'parked' });
    });
    it('pause mode: stays covered (no new pause) while the player is open but paused', () => {
        assert.deepStrictEqual(decide({ driveMode: 'pause', parked: MOVING, media: PLAYER }), { cover: true, pause: false, mute: false, reason: 'moving' });
    });
    it('audio mode: cover only, playback and sound continue', () => {
        assert.deepStrictEqual(decide({ driveMode: 'audio', parked: MOVING, media: PLAY }), { cover: true, pause: false, mute: false, reason: 'moving' });
    });
    it('allow mode: no restriction, speed not checked', () => {
        for (const parked of [MOVING, UNKNOWN, undefined])
            assert.deepStrictEqual(decide({ driveMode: 'allow', parked, media: PLAY }), { cover: false, pause: false, mute: false, reason: 'allow' });
    });
    it('unknown speed (after the 5 s grace) counts as moving', () => {
        assert.deepStrictEqual(decide({ driveMode: 'pause', parked: UNKNOWN, media: PLAY }), { cover: true, pause: true, mute: false, reason: 'unknown-speed' });
        assert.deepStrictEqual(decide({ driveMode: 'audio', parked: undefined, media: PLAY }), { cover: true, pause: false, mute: false, reason: 'unknown-speed' });
        assert.strictEqual(decide({ driveMode: 'pause', parked: GRACE, media: PLAY }).cover, false);
    });
    it('catalogue browsing is always allowed', () => {
        for (const mode of ['pause', 'audio', 'allow'])
            assert.strictEqual(decide({ driveMode: mode, parked: MOVING, media: IDLE }).cover, false);
        assert.strictEqual(decide({ driveMode: 'pause', parked: MOVING }).reason, 'idle');
    });
    it('an unknown driveMode fails closed as pause', () => {
        assert.deepStrictEqual(decide({ driveMode: 'nope', parked: MOVING, media: PLAY }), { cover: true, pause: true, mute: false, reason: 'moving' });
        assert.deepStrictEqual(decide({ parked: MOVING, media: PLAY }).pause, true);
        assert.strictEqual(decide().cover, false);
    });
});

describe('DriveGate edges', () => {
    it('pauseNow on the rising edge, then every retryMs while still playing', () => {
        let t = 0;
        const g = new DriveGate({ now: () => t, retryMs: 1500 });
        const input = { driveMode: 'pause', parked: MOVING, media: PLAY };
        assert.strictEqual(g.update(input).pauseNow, true);
        t = 500; assert.strictEqual(g.update(input).pauseNow, false);
        t = 1500; assert.strictEqual(g.update(input).pauseNow, true);
        t = 1600; const paused = g.update({ driveMode: 'pause', parked: MOVING, media: PLAYER });
        assert.strictEqual(paused.pauseNow, false); assert.strictEqual(paused.cover, true);
        t = 1700; assert.strictEqual(g.update(input).pauseNow, true);   // played again: pause again at once
        t = 1800; const audio = g.update({ driveMode: 'audio', parked: MOVING, media: PLAY });
        assert.strictEqual(audio.pauseNow, false); assert.strictEqual(audio.cover, true);
    });
});
