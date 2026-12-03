# Building and publishing a release

The Store channel is **GitHub Releases** of `usbkrapal/mgu-lampa` with a
schema-2 `catalog.json` in the release tagged `catalog`. A release holds:

- `mgu-lampa@<v>.tgz` — the root runtime tool (this folder, `release/build.py`);
- `lampa@<v>.tgz` — the app (`tools/build_store.py --release-package`);
- `runtime-provenance.json`, `catalog.json`, `SHA256SUMS`.

The shared engine `mgu-browser-engine` 0.1.0 is **not** built here: the user
enables the `pllanaio/mgu-browser` (Releases) source, which provides it.

Nothing in the build tags, pushes or uploads. Publishing happens only in
`.github/workflows/release.yml`, after a maintainer pushes a `v<version>` tag.

## Build host

Debian 12 x86_64, unprivileged user (the build refuses root):

```sh
apt-get install python3 nodejs libnode-dev gcc patchelf libjpeg62-turbo-dev dpkg-dev binutils
```

On macOS use a container: `docker run --platform linux/amd64 -v "$PWD":/src -w /src debian:12 …`.

## Runtime tool

```sh
node tools/gen_paths.js --check                       # native/paths.h matches identity.json
python3 release/native_build.py --out /tmp/sysroot    # pinned Debian musl-dev 1.2.3-1
python3 release/build.py --out /tmp/out --native-sysroot /tmp/sysroot
```

`build.py`:

- compiles `lampa-backend-launch`, `lampa-browser-launch` (static musl),
  `lampa-audio-bridge` (stock `/lib/ld-linux-x86-64.so.2`, GLIBC ≤ 2.27),
  `backend/peer_uid.node`, `backend/jpeg_frame.node` (N-API 3) and copies
  `libjpeg.so.62` + its copyright; every ELF is audited (`readelf`);
- stages `backend/*.js` (from `src/backend` + flat `src/shared`), `shared/`,
  `network/{control,uplink_adapter,wifi_profile}.js`, `runtime/*.js`,
  `check.sh`, licenses and `build-provenance.json`;
- writes `component.json` (ARCHITECTURE §7.4: uid 3917, units, recmgr,
  crashNames, activate/check hooks, `files[]` with sha256 and mode);
- writes a deterministic `.tgz`: sorted regular files, modes 0644/0755,
  uid/gid/mtime 0, gzip mtime 0. Two builds of the same tree and helpers give
  the same sha256.

`--native-from DIR` packages helpers built elsewhere (tests on macOS). Such a
build is marked `"prebuilt": true` and `publish.py prepare` refuses it.

## Publishing (CI)

```sh
python3 release/publish.py prepare --out /tmp/out --commit <40-hex>
python3 release/publish.py publish --out /tmp/out --tag v<version>
```

- `prepare` (offline) checks the packaged helpers against the provenance,
  writes `catalog.json` (tool row, plus the app row when `lampa@<v>.tgz` is in
  `--out`), `SHA256SUMS` and `publication-build.json`.
- `publish` verifies every prepared hash, requires the tag to point at the
  prepared commit, uploads into a **draft** release, re-downloads and checks
  every asset, publishes the release and only then switches `catalog.json`
  in the `catalog` release (the new catalog is uploaded under a pending name
  and verified first; the previous one is kept as `catalog-before-<v>.json`).

Rules: never replace the bytes of a published version (a changed build needs
a new version); drafts and prereleases are ignored by the Store; `@` is
written `%40` in URLs; the app artifact never contains `node_modules/oap-sdk`.

## Installing (users)

1. In MGU Store add the sources `pllanaio/mgu-browser` (**Releases**) and
   `usbkrapal/mgu-lampa` (**Releases**); keep the official Store source
   (mgu-uplink, mgu-render, mgu-deploy).
2. Install **Lampa**. The Store also installs the engine, uplink, render,
   deploy and the `mgu-lampa` runtime.
3. Accept the head-unit restart: the new services are whitelisted by recmgr
   only at the next start (`runtime/activate.js`).
4. Open Lampa → Wi-Fi if the unit is offline.

## License

MIT. Forked from `pllanaio/mgu-browser` (MIT); see `THIRD_PARTY_NOTICES.md`.
