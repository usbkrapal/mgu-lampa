# Third-party notices

mgu-lampa's own code is MIT licensed (see `LICENSE`). Code copied from other
projects keeps its original copyright and license, reproduced below or in
`licenses/`. The MIT grant does not relicense fonts, libraries, Lampa or the BMW SDK.

## Included: MGU Browser (pllanaio/mgu-browser) — MIT

Copyright (c) 2026 Leon Pllana and contributors. Full text: `licenses/mgu-browser-MIT.txt`.

Upstream commit `fe5398a284e701a14a2cc2e13217e3c1a5467ee3` (v0.16.1).
Copied verbatim (hashes in the `VENDOR.json` files, verified by
`node tools/vendor_check.js`):

- `src/shared/ipc_protocol.js`;
- `src/frontend/{native_image_bridge,browser_layout,visibility_gate,browser_shutdown,browser_vehicle_audio}.js`
  (`src/frontend/VENDOR.json`);
- the `require()` closure of `backend/server.js` in `src/backend/`
  (`src/backend/VENDOR.json`); files listed under `forked` there are modified
  copies and keep the same MIT notice;
- `tools/kit_shutdown.py`; `tools/fetch_kit.py` and `tools/vendor_*.js` adapt
  the kit download/verification logic of `tools/build_store.py`.

Forked files (runtime, network, native launchers, units, release scripts) are
derived from the same upstream and carry the same notice. In the frontend,
`src/frontend/lampa_client.js` (from `src/browser_client.js`),
`src/frontend/service_status.js` (from `src/browser_service_status.js`),
`src/frontend/lampa_app.js` (structure and vehicle-audio pattern of
`apps/mgu_browser/chromium_frontend.js`), `src/frontend/touch_bridge.js` and the
keyboard rows in `src/frontend/lampa_locale.js` are derived the same way.

## Included frontend: idrive7-apps app kit — MIT

[cauliflowermossgrape/idrive7-apps](https://github.com/cauliflowermossgrape/idrive7-apps),
Copyright (c) 2026 cauliflowermossgrape (and translation contributors). Full text:
`licenses/idrive7-apps-MIT.txt`. The kit is not committed; `tools/fetch_kit.py`
and `tools/build_store.py` download the pinned commit
`9b5e9cf8a49399939d51d3458fb29b6a3cec8346` (SHA-256
`153634148de77dfa88b21a3c7d9c1afd6d27ad528f932f79f98666e02dfeb150`) and the
built app ships it with its LICENSE. The proprietary BMW SDK (`oap-sdk`) is
never included; MGU Store supplies it on the head unit.

## Included: Ubuntu UI fonts — Ubuntu Font Licence 1.0

`assets/ui-fonts/` (copied from MGU Browser) contains Ubuntu Regular/Bold/Light
TTF sources and bitmap atlases derived from them ("Ubuntu derivative MGU Browser
UI"). Copyright 2011 Canonical Ltd. Licence and copyright files are in that
folder (`LICENSE.txt`, `COPYRIGHT.txt`). MIT does not replace the UFL.

## Runtime tool binaries

The release tool `mgu-lampa` contains native launchers statically linked with
**musl** (MIT; `LICENSE.musl` ships with the tool) and **libjpeg-turbo**
(IJG/BSD-style/zlib terms; its copyright ships beside `libjpeg.so.62`).

## Required at runtime, not included

- **MGU Browser Chromium engine** (`mgu-browser-engine`, from the
  `pllanaio/mgu-browser` Releases source): Debian Chromium with its own notices
  and corresponding source, distributed by that project.
- **mgu-uplink, mgu-render, mgu-deploy**: official MGU Store components.
- **Lampa** (lampa.mx, yumata/lampa, GPL-2.0): loaded by the browser from its
  own website at run time. No Lampa code is bundled, copied or redistributed
  here. No Lampa plugins, parsers, sources or torrent integrations are
  pre-installed or pre-configured.
