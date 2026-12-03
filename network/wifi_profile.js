'use strict';
// Wi-Fi input validation for the shared mgu-uplink path. Fork of
// pllanaio/mgu-browser network/wifi_profile.js (MIT): the legacy connman
// profile writer (save/ssid) is dropped because mgu-uplink stores networks
// itself; the rules follow mgu-uplink's README (WPA2/WPA3 personal: 8..63
// printable ASCII; open networks without a password). Messages are short
// English texts; the app localizes them.
const ERR = {
    ssid: 'Invalid network name',
    psk: 'Password must be 8 to 63 printable ASCII characters'
};
function validateSsid(ssid) {
    if (typeof ssid !== 'string' || !ssid.length || Buffer.byteLength(ssid, 'utf8') > 32 || /[\x00-\x1f\x7f]/.test(ssid)) throw new Error(ERR.ssid);
    return ssid;
}
// null/undefined/'' = no password (a saved or an open network).
function validatePsk(psk) {
    if (psk === null || psk === undefined || psk === '') return null;
    if (typeof psk !== 'string' || psk.length < 8 || psk.length > 63 || /[^\x20-\x7e]/.test(psk)) throw new Error(ERR.psk);
    return psk;
}
function validate(ssid, psk) { validateSsid(ssid); return validatePsk(psk); }
module.exports = { validate, validateSsid, validatePsk, ERR };
