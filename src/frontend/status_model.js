'use strict';
// status_model.js - fallback / offline states (ARCHITECTURE §6, DECISIONS #3). Pure.
//   evaluate({svc, conn, wifi, probe, lampa, fault, parked, media, driveMode, drive, mode, onMirror})
//     -> {severity, chip:{text, tone, args}, banner, overlay, primary, row}
// svc:    service_status.js result ({state, error?} | null when the status file is missing)
// conn:   backend socket connected (bool)
// wifi:   last wifiStatus ({connected, uplink?, ssid, supported?, ...} | null = not known yet);
//         supported:false (no Wi-Fi control) leaves online/offline to the probe
// probe:  last 'network' probe ({dns, https, status, error} | null)
// lampa:  {ready, bootTimeout, noNetwork, offsite} from 'lampa' events
// fault:  last backend 'fault' message (string | null)
// parked/media/driveMode: drive_gate.js inputs; or pass `drive` (a decide() result) directly
// mode:   frontend mode ('home'|'wifi'|'settings'|'lampa'|...)
// onMirror: Lampa currently loads from the mirror (the boot-timeout action switches back)
//
// severity: 'ok'|'info'|'warn'|'crit'. tone: 'ok'|'warn'|'crit'|'dim'.
// overlay: {kind, title, detail, args, actions:[{id,label}], spinner?, bar?} | null.
//   Full-screen kinds: service-missing, waiting-app, service-failed, starting, offline,
//   no-https, boot-timeout, fault, driving, loading. bar:true (bottom bar): offsite.
// banner: a locale key for a one-line notice in shell modes (or null).
// primary: the action id that gets focus (or null).
// Every text (title, detail, label, banner, chip.text) is a locale KEY; values to put into
// {placeholders} are in `args` (literal, e.g. ssid). Raw error texts (German/English from the
// backend) stay in args.error for diagnostics only: no shown text has an {error} placeholder,
// the detail lines are localized advice and the raw text is in About -> Diagnostics.
// The first matching row wins, except that the driving overlay (row 10) is checked right
// after the service rows: it is a safety cover and must beat the offsite bar and network rows.

const gate = require('./drive_gate');

const FAILED = ['setup_failed', 'backend_launch_failed', 'backend_exited'];
const STARTING = ['preparing', 'starting'];

function act(id) { return { id: id, label: 'action.' + id }; }

function overlay(kind, title, detail, args, actions, extra) {
    const o = { kind: kind, title: title, detail: detail || null, args: args || {}, actions: (actions || []).map(act) };
    return extra ? Object.assign(o, extra) : o;
}

function result(row, severity, chip, banner, ov, primary) {
    return { row: row, severity: severity, chip: chip, banner: banner || null, overlay: ov || null,
        primary: primary === undefined ? (ov && ov.actions.length ? ov.actions[0].id : null) : primary };
}

function chip(text, tone, args) { return { text: text, tone: tone, args: args || {} }; }

function clip(s, n) { return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n || 160); }

function evaluate(input) {
    input = input || {};
    const svc = input.svc || null, conn = input.conn === true, wifi = input.wifi || null;
    const probe = input.probe || null, lampa = input.lampa || {}, inLampa = input.mode === 'lampa';
    const svcState = svc && typeof svc.state === 'string' ? svc.state : null;

    // 1. not installed / not rebooted yet
    if (!conn && (!svc || svcState === 'missing'))
        return result(1, 'crit', chip('chip.serviceMissing', 'crit'), null,
            overlay('service-missing', 'status.serviceMissing', 'status.serviceMissingDetail', null, ['close']));
    // 2. the runtime waits for the app's uid (uids.txt) - needs a head-unit restart
    if (svcState === 'waiting_for_app')
        return result(2, 'crit', chip('chip.serviceMissing', 'crit'), null,
            overlay('waiting-app', 'status.waitingApp', 'status.waitingAppDetail', null, ['close']));
    // 3. the service failed
    if (FAILED.indexOf(svcState) >= 0) {
        const err = clip(svc.error);
        const detail = /engine/i.test(err) ? 'status.engineMissing' : 'status.failedDetail';
        return result(3, 'crit', chip('chip.serviceFailed', 'crit'), null,
            overlay('service-failed', 'status.serviceFailed', detail, { error: err }, ['retry', 'close']));
    }
    // 4. starting / reconnecting
    if (STARTING.indexOf(svcState) >= 0 || !conn)
        return result(4, 'warn', chip('chip.starting', 'warn'), null,
            overlay('starting', 'status.starting', null, null, [], { spinner: true }), null);

    // 10. driving (safety cover; see the note above)
    const drive = input.drive || gate.decide({ driveMode: input.driveMode, parked: input.parked, media: input.media });
    // Without Wi-Fi control (no mgu-uplink, or the laptop backend: supported:false) the
    // Wi-Fi status says nothing about the uplink: the head unit may be online another way.
    // Then the network probe decides (null while it has not answered).
    const probed = probe && typeof probe.https === 'boolean' ? probe.https : null;
    const online = wifi ? (wifi.supported === false ? probed : wifi.uplink ? wifi.uplink === 'online' : wifi.connected === true) : null;
    const okChip = online === true ? chip(wifi.ssid ? 'chip.wifi' : 'chip.online', 'ok', { ssid: clip(wifi.ssid, 32) })
        : online === false ? chip('chip.offline', 'crit') : chip('chip.checking', 'dim');
    if (drive.cover)
        return result(10, 'crit', okChip, null,
            // the text follows the setting: in 'pause' the video stays paused (drive.pause is only
            // true until the pause took effect), in 'audio' the sound goes on
            overlay('driving', 'drive.title', (input.driveMode !== undefined ? gate.mode(input.driveMode) === 'audio' : !drive.pause) ? 'drive.detailAudio' : 'drive.detailPause',
                { reason: drive.reason }, ['ok'], { reason: drive.reason, pause: drive.pause }));

    // 5. no uplink
    if (online === false)
        return result(5, 'crit', okChip, inLampa ? null : 'status.offline',
            inLampa ? overlay('offline', 'status.offline', 'status.offlineDetail', null, ['wifi']) : null, 'wifi');
    // 6. online but DNS/HTTPS fails
    if (probe && probe.https === false) {
        const ov = overlay('no-https', 'status.noHttps', 'status.probeDetail',
            { error: clip(probe.error) }, ['check', 'wifi']);
        return result(6, 'warn', chip('chip.noHttps', 'warn'), inLampa ? null : 'status.noHttps', inLampa ? ov : null, 'check');
    }
    // 7. lampa.mx does not answer
    if (lampa.bootTimeout) {
        const ov = overlay('boot-timeout', lampa.noNetwork ? 'status.bootTimeoutNoNetwork' : 'status.bootTimeout',
            'status.bootTimeoutDetail', null, ['reload', input.onMirror ? 'mainServer' : 'mirror', 'wifi']);
        return result(7, 'warn', okChip, inLampa ? null : 'status.bootTimeout', inLampa ? ov : null, 'reload');
    }
    // 8. browser fault
    if (input.fault) {
        const ov = overlay('fault', 'status.fault', 'status.faultDetail', { error: clip(input.fault) }, ['restart']);
        return result(8, 'crit', okChip, inLampa ? null : 'status.fault', inLampa ? ov : null, 'restart');
    }
    // 9. off-site page
    if (lampa.offsite && inLampa)
        return result(9, 'info', okChip, null, overlay('offsite', 'status.offsite', null, null, ['return'], { bar: true }), 'return');
    // loading Lampa
    if (inLampa && lampa.ready !== true)
        return result(11, 'info', okChip, null, overlay('loading', 'status.loading', null, null, [], { spinner: true }), null);
    return result(0, online === null ? 'info' : 'ok', okChip, null, null, null);
}

module.exports = { evaluate: evaluate, FAILED: FAILED, STARTING: STARTING };
