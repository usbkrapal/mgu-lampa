# mgu-uplink integration (Wi-Fi)

Lampa never touches the radio, wpa_supplicant, DHCP, routes or the system
resolver. All Wi-Fi work is done by the official MGU Store tool **mgu-uplink**
(source: `robertnisipeanu/mgu-store`, `native/mgu-uplink`). This page records
what we verified about its control interface and how Lampa uses it.

## Source checked

- Repository `robertnisipeanu/mgu-store`, branch `main`, commit
  `92de68eb324bbfea0ea0ce6c592e94129d29a341` (fetched 2026-12-03 through the
  public GitHub API, unauthenticated).
- Files read: `native/mgu-uplink/ctl.go` (request table and socket setup),
  `wifi.go` (`forget`, status fields), `README.md` ("Requests"), `CHANGELOG.md`,
  `component.json` (current version **0.7.20**).
- Re-checked 2026-12-03 against `main` at `ed56835450775e0cc5ef2dd021f33b20bd2c020e`:
  `ctl.go` still documents and dispatches `wifi-forget` (`case "wifi-scan",
  "wifi-connect", "wifi-forget"` → `w.forget(r.SSID)`) and still creates the
  socket with `os.Chmod(path, 0600)`.

## Findings

| Question | Answer | Where |
|---|---|---|
| Control socket | `/run/mgu-uplink/ctl.sock`, Unix stream, **mode 0600, root only** (`os.Chmod(path, 0600)`) | `ctl.go listenCtl` |
| Framing | one JSON object + `\n` in (≤ 4096 bytes), one JSON line out, one request per connection, 10 s deadline | `ctl.go serveCtl` |
| Reply | `{"ok":true}` or `{"ok":false,"error":"…"}` | `ctl.go` |
| Ops | `prefer`, `wifi-enable{on}`, `wifi-5ghz{on}`, `usb-phone{on}`, `wifi-scan`, `wifi-connect{ssid,psk}`, **`wifi-forget{ssid}`** | `ctl.go request()`, README "Requests" |
| Is there a forget op? | **Yes: `{"op":"wifi-forget","ssid":"…"}`** — "forget a saved network". Implemented by `wifiProvider.forget(ssid)`: validates the SSID, cancels a join in progress, removes the network from the saved set | `ctl.go`, `wifi.go:1153` |
| Since which version | The request list `prefer, wifi-enable, wifi-scan, wifi-connect, wifi-forget` was introduced in **0.7.0** | `CHANGELOG.md` "0.7.0" |
| Open networks | `wifi-connect` **without `psk`** (or `psk:""`) joins "a saved network, or an open one" | `ctl.go` header comment, README |
| Passwords | WPA2/WPA3 personal, 8–63 printable characters; never logged or echoed | README "Wi-Fi" |
| `wifi-enable` | needs `"on": true|false` explicitly; `on:true` also scans once | `ctl.go` |
| Unknown op | error text `unknown op "<op>"` | `ctl.go` |
| Status | `/run/mgu-uplink/status.json`: top-level `state` (`online` …), `wifi{enabled, link (off/unavailable/idle/scanning/connecting/connected/online/failed), ssid, ip, signal, networks[{ssid,signal,secure,saved,current}], saved[], scanning, error, backend}` | `wifi.go wifiStatus` |
| Lease | `/run/mgu-uplink/lease.json` `{interface, ip, prefix, router, dns[], …}` while online | README |
| Routing | only uids registered by mgu-deploy (`/var/opt/mgu-uplink/uids.d/<component>`, from the tool's `component.json` `uids`) get Internet | README "Config" |

## Consequences for mgu-lampa

1. **A root broker is required.** ctl.sock is root-only 0600, so neither the
   app UID nor the backend UID 3917 can talk to it. `network/control.js`
   (service `mgu-lampa-wifi`, root) accepts only peer UID 3917
   (`SO_PEERCRED`) on `/run/mgu-lampa-wifi/control.sock` (0660 root:3917) and
   relays a fixed set of requests.
2. **Forget is supported.** The tool requires `mgu-uplink` ≥ 0.7.3, which has
   `wifi-forget`. Gating, as a safety net:
   - `UplinkAdapter` reads the installed version from the
     `/var/opt/mgu-uplink/current` link (`…/versions/X.Y.Z`). A version below
     0.7.0 → `capabilities().forget === false`. An unknown version → `true`
     (the Store dependency guarantees ≥ 0.7.3).
   - If uplink answers `unknown op`, the adapter switches `forget` off for the
     rest of the broker's life and returns "Forget is not supported by this
     mgu-uplink".
   - The UI shows "Забыть сеть" only when `capabilities.forget` is true;
     otherwise the hint "Забыть сеть можно в MGU Store → Wi-Fi".
3. **Open networks work through Lampa.** `connect(ssid, null)` (or an empty
   password) sends `wifi-connect{ssid}` without `psk`. DECISIONS #7 expected
   that open networks might need the MGU Store; per the source they do not.
   If uplink rejects the join, its error text is shown.
4. Secure networks need 8–63 printable ASCII characters (a 64-hex PMK is not
   accepted on this path).

## Broker protocol (`/run/mgu-lampa-wifi/control.sock`)

One JSON line in (≤ 4096 bytes), one JSON line out, one request per
connection, at most 8 concurrent connections. Unknown fields are ignored.

| Request | Uplink requests | Result |
|---|---|---|
| `{"op":"status"}` | — (reads status.json, lease.json) | status (below) |
| `{"op":"capabilities"}` | — | `{forget:bool, openNetworks:true, uplinkVersion:string|null}` |
| `{"op":"scan"}` | `wifi-enable{on:true}`, `wifi-scan`, wait 8.5 s | `{supported:true, shared:true, networks:[{ssid,signal,secure,saved,current,frequency:0}]}` (≤ 32) |
| `{"op":"connect","ssid":"…","password":"…"\|null}` | `wifi-enable{on:true}`, `wifi-connect{ssid[,psk]}` | status + `joining:true` |
| `{"op":"reconnect"}` | `wifi-enable{on:true}`, `wifi-connect{ssid}` (current or first saved) | status + `joining:true` |
| `{"op":"forget","ssid":"…"}` | `wifi-forget{ssid}` | status |

Status shape: `{supported:true, shared:true, ssid, saved:bool, joining:bool,
connected:bool (uplink state online), error, link, uplink, signal:int|null,
ip:string|null, savedList:[ssid…≤16]}`.

Reply: `{"result":…}` or `{"error":"<text>"}`. Fixed broker/adapter error
texts (the app localizes them): `Invalid Wi-Fi request`, `Unknown Wi-Fi
operation`, `Invalid network name`, `Password must be 8 to 63 printable ASCII
characters`, `No saved network`, `Forget is not supported by this mgu-uplink`,
`Uplink not answering`, `Uplink not started`, `Bad uplink reply`,
`Incomplete uplink reply`. Other texts come from mgu-uplink itself (control
characters removed, ≤ 256 characters).

Uplink requests are serialized inside the broker (one at a time), so a second
scan or connect waits instead of racing the first.

Socket timeouts in the broker: 3 s (status, capabilities), 11 s (connect,
reconnect, forget), 24 s (scan). The backend's client (`src/backend/wifi_control.js`)
should use ≥ 25 s for scan and ≥ 12 s for connect/reconnect/forget.

## Security notes

- The password travels app → backend → broker → uplink in one message per hop;
  each hop nulls it after writing; no reply, log or status contains it; nothing
  is stored by mgu-lampa (mgu-uplink keeps saved networks root-only).
- The broker's socket is created under umask 0177 (0600) and only then
  `chown root:3917` + `chmod 0660`, so no other group can connect in between.
- `RuntimeDirectory=mgu-lampa-wifi` must be root-owned and not group/world
  writable, checked before the socket is created.
