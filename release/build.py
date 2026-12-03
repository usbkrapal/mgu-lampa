"""Build the mgu-lampa runtime tool (mgu-lampa@<version>.tgz).

Fork of pllanaio/mgu-browser release/build.py (MIT, Copyright (c) 2026 Leon
Pllana and contributors; see THIRD_PARTY_NOTICES.md). Changes: runtime tool
only (the shared engine mgu-browser-engine 0.1.0 is a dependency and is never
built here), identity from src/shared/identity.json, every native helper is
compiled from this repository (release/native_build.py), component.json per
ARCHITECTURE section 7.4, normalized modes and a deterministic archive.

    python3 release/native_build.py --out /tmp/sysroot          # once
    python3 release/build.py --out /tmp/out --native-sysroot /tmp/sysroot

--native-from DIR packages helpers built elsewhere (same names as in the tool,
e.g. DIR/lampa-backend-launch, DIR/backend/peer_uid.node); the provenance then
says "prebuilt" and release/publish.py refuses such a build. It exists for
packaging tests on non-Linux hosts.

This script writes only --out and a temporary staging folder. It never
tags, pushes or uploads anything (see release/publish.py).
"""
import argparse
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import sys
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).resolve().parent))
import native_build  # noqa: E402

OWNER = 'usbkrapal'
REPOSITORY = OWNER + '/mgu-lampa'
ENGINE_VERSION = '0.1.0'
REQUIRES = {'mgu-browser-engine': ENGINE_VERSION, 'mgu-uplink': '0.7.3', 'mgu-deploy': '0.7.17'}
TITLE = 'Lampa — сервис (Chromium + Wi-Fi)'
NETWORK_FILES = ('control.js', 'uplink_adapter.js', 'wifi_profile.js')
RUNTIME_FILES = ('identity.js', 'setup.js', 'launch.js', 'activate.js', 'check.js', 'startup_status.js')
NATIVE_OUTPUTS = ('lampa-backend-launch', 'lampa-browser-launch', 'lampa-audio-bridge',
                  'backend/peer_uid.node', 'backend/jpeg_frame.node',
                  'backend/codec/libjpeg.so.62', 'backend/codec/COPYRIGHT.libjpeg-turbo', 'LICENSE.musl')
EXECUTABLES = {'lampa-backend-launch', 'lampa-browser-launch', 'lampa-audio-bridge', 'check.sh'}


def sha(file):
    value = hashlib.sha256()
    with Path(file).open('rb') as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            value.update(chunk)
    return value.hexdigest()


def identity():
    data = json.loads((ROOT / 'src/shared/identity.json').read_text())
    for key in ('appId', 'toolId', 'serviceUid', 'root'):
        if key not in data:
            raise RuntimeError('identity.json lacks ' + key)
    return data


def package_version():
    return json.loads((ROOT / 'package.json').read_text())['version']


def units(ident):
    tool = ident['toolId']
    return [tool + '-backend.service', tool + '-wifi.service']


def component_metadata(version, ident=None):
    """component.json without files[] (ARCHITECTURE 7.4)."""
    ident = ident or identity()
    names = units(ident)
    return {
        'id': ident['toolId'], 'kind': 'tool', 'version': version,
        'title': TITLE, 'mguHmi': ['ID7'],
        'internet': True, 'uids': [ident['serviceUid']],
        'requires': dict(REQUIRES),
        'units': [{'name': n} for n in names],
        'enable': [{'unit': n, 'target': 'multi-user.target'} for n in names],
        'recmgr': [n[:-len('.service')] for n in names],
        'crashNames': ['lampa-backend-launch', 'lampa-browser-launch', 'lampa-audio-bridge'],
        'restart': list(names),
        'activate': ['node', 'runtime/activate.js'],
        'check': ['check.sh'],
        'uninstallable': True,
    }


def copy(source, destination):
    destination = Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists():
        raise RuntimeError('Duplicate tool payload path: ' + str(destination))
    shutil.copyfile(source, destination)


def stage_sources(files, ident):
    """JavaScript, identity, notices: everything except native helpers."""
    backend = ROOT / 'src/backend'
    for file in sorted(backend.glob('*.js')):
        copy(file, files / 'backend' / file.name)
    # ipc_protocol.js and identity.json are shared with the app: flat next to server.js
    for file in sorted((ROOT / 'src/shared').iterdir()):
        if file.is_file() and file.suffix in ('.js', '.json'):
            copy(file, files / 'backend' / file.name)
            copy(file, files / 'shared' / file.name)
    for name in NETWORK_FILES:
        copy(ROOT / 'network' / name, files / 'network' / name)
    for name in RUNTIME_FILES:
        copy(ROOT / 'runtime' / name, files / 'runtime' / name)
    copy(ROOT / 'check.sh', files / 'check.sh')
    copy(ROOT / 'LICENSE', files / 'LICENSE')
    copy(ROOT / 'THIRD_PARTY_NOTICES.md', files / 'THIRD_PARTY_NOTICES.md')
    for file in sorted((ROOT / 'licenses').glob('*')):
        if file.is_file():
            copy(file, files / 'licenses' / file.name)


def stage_prebuilt(files, source):
    source = Path(source).resolve()
    for name in NATIVE_OUTPUTS:
        file = source / name
        if file.is_symlink() or not file.is_file():
            raise RuntimeError('Prebuilt native file missing: ' + name)
        copy(file, files / name)
    return {'prebuilt': True, 'helpers': {n: {'sha256': sha(files / n)} for n in NATIVE_OUTPUTS}}


def normalize_modes(stage):
    for file in stage.rglob('*'):
        if file.is_symlink():
            raise RuntimeError('Symlink in tool payload: ' + str(file))
        if file.is_dir():
            file.chmod(0o755)
        elif file.is_file():
            rel = file.relative_to(stage).as_posix()
            name = rel[len('files/'):] if rel.startswith('files/') else rel
            file.chmod(0o755 if name in EXECUTABLES else 0o644)
        else:
            raise RuntimeError('Nonregular tool payload: ' + str(file))


def deterministic_tgz(stage, artifact):
    """Sorted regular files, uid/gid/mtime 0, fixed modes, gzip mtime 0."""
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode='w', format=tarfile.USTAR_FORMAT) as archive:
        for file in sorted(stage.rglob('*'), key=lambda p: p.relative_to(stage).as_posix()):
            if file.is_dir():
                continue
            if file.is_symlink() or not file.is_file():
                raise RuntimeError('Nonregular tool payload')
            item = tarfile.TarInfo(file.relative_to(stage).as_posix())
            item.size = file.stat().st_size
            item.mode = file.stat().st_mode & 0o777
            item.uid = item.gid = item.mtime = 0
            item.uname = item.gname = ''
            with file.open('rb') as source:
                archive.addfile(item, source)
    with Path(artifact).open('wb') as target, gzip.GzipFile(fileobj=target, filename='', mode='wb', mtime=0, compresslevel=9) as gz:
        gz.write(raw.getvalue())


def tool(stage, metadata, output):
    rows = []
    files = stage / 'files'
    for file in sorted(files.rglob('*'), key=lambda p: p.relative_to(files).as_posix()):
        if file.is_file():
            rows.append({'path': file.relative_to(files).as_posix(), 'mode': format(file.stat().st_mode & 0o7777, '04o'), 'sha256': sha(file)})
    metadata = dict(metadata)
    metadata['files'] = rows
    (stage / 'component.json').write_text(json.dumps(metadata, indent=2, ensure_ascii=False) + '\n')
    (stage / 'component.json').chmod(0o644)
    artifact = Path(output) / (metadata['id'] + '@' + metadata['version'] + '.tgz')
    deterministic_tgz(stage, artifact)
    return {'id': metadata['id'], 'kind': 'tool', 'version': metadata['version'], 'title': metadata['title'],
            'mguHmi': ['ID7'], 'requires': metadata['requires'],
            'artifact': {'name': artifact.name, 'size': artifact.stat().st_size, 'sha256': sha(artifact)},
            'uninstallable': True, 'author': OWNER}


def build_runtime(work, output, version, native_sysroot=None, native_from=None):
    ident = identity()
    stage = Path(work) / 'runtime-tool'
    files = stage / 'files'
    files.mkdir(parents=True)
    stage_sources(files, ident)
    if native_from:
        built = stage_prebuilt(files, native_from)
    elif native_sysroot:
        if os.name != 'posix' or os.uname().machine != 'x86_64' or sys.platform != 'linux':
            raise SystemExit('Linux x86_64 build host required for native helpers')
        built = native_build.build_native(ROOT, files, work, native_sysroot)
    else:
        raise SystemExit('--native-sysroot (or --native-from for packaging tests) is required')
    record = {'version': version, 'tool': ident['toolId'], 'engineComponent': ENGINE_VERSION,
              'identitySha256': sha(ROOT / 'src/shared/identity.json'),
              'nativeSources': {n: sha(ROOT / 'native' / n) for n in sorted(os.listdir(ROOT / 'native')) if n.endswith(('.c', '.h'))},
              'builtNative': built}
    text = json.dumps(record, indent=2, sort_keys=True) + '\n'
    (files / 'build-provenance.json').write_text(text)
    (Path(output) / 'runtime-provenance.json').write_text(text)
    for name in units(ident):
        copy(ROOT / 'units' / name, stage / 'units' / name)
    normalize_modes(stage)
    return tool(stage, component_metadata(version, ident), output)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--out', required=True)
    parser.add_argument('--version', help='Defaults to package.json version')
    parser.add_argument('--native-sysroot', type=Path, help='Verified musl sysroot from release/native_build.py')
    parser.add_argument('--native-from', type=Path, help='Package prebuilt helpers (tests only; not publishable)')
    args = parser.parse_args()
    if args.native_sysroot and args.native_from:
        parser.error('choose --native-sysroot or --native-from')
    if hasattr(os, 'geteuid') and os.geteuid() == 0:
        raise SystemExit('Refusing to build as root')
    version = args.version or package_version()
    if version != package_version():
        raise SystemExit('Version differs from package.json')
    output = Path(args.out).resolve()
    output.mkdir(parents=True, exist_ok=True)
    if list(output.iterdir()):
        raise SystemExit('Release output must be empty')
    with tempfile.TemporaryDirectory(prefix='mgu-lampa-release-') as temporary:
        entries = [build_runtime(Path(temporary), output, version, args.native_sysroot, args.native_from)]
    (output / 'components.json').write_text(json.dumps(entries, indent=2, ensure_ascii=False) + '\n')
    print(json.dumps(entries, indent=2, ensure_ascii=False))


if __name__ == '__main__':
    main()
