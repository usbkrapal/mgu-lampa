"""Build the Lampa frontend in MGU Store's unprivileged Python sandbox.

Fork of tools/build_store.py from pllanaio/mgu-browser 0.16.1 (MIT,
Copyright (c) 2026 Leon Pllana and contributors; see THIRD_PARTY_NOTICES.md).

The Store supplies oap-sdk from the owner's stock donor. Only the pinned,
public idrive7-apps kit is downloaded and verified by SHA-256; no BMW SDK,
no Chromium and no Lampa code is downloaded or bundled. Exactly one frontend
.tgz is written to MGU_OUT. The native runtime tool (mgu-lampa) is built
separately by release/build.py.

Store invocation (mgu-repo.json):
    python3 tools/build_store.py --app {id} --version {version} --source {dir}
Release / local:
    MGU_OUT=out python3 tools/build_store.py --app lampa --version 0.1.0 \
        --source apps/lampa --release-package
Development only: --kit-dir .kit uses the tree tools/fetch_kit.py already
verified (marker KIT_COMMIT must match); MGU_KIT_ARCHIVE=<file> uses an
offline copy of the archive (same mandatory hash).
"""
import argparse
import gzip
import hashlib
import importlib.util
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import sys
import tarfile
import tempfile
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parent))
from kit_shutdown import patch_shutdown  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
KIT_COMMIT = '9b5e9cf8a49399939d51d3458fb29b6a3cec8346'
KIT_SHA256 = '153634148de77dfa88b21a3c7d9c1afd6d27ad528f932f79f98666e02dfeb150'
KIT_URL = 'https://codeload.github.com/cauliflowermossgrape/idrive7-apps/tar.gz/' + KIT_COMMIT
ARCHIVE_LIMIT = 64 * 1024 * 1024
TREE_LIMIT = 32 * 1024 * 1024
FONT_FILES = ('label.json', 'bold.json', 'light.json', 'LICENSE.txt', 'COPYRIGHT.txt')
# Files of apps/<id>/ the package needs besides its *.js modules.
APP_FILES = ('app.json', 'icon.png')
REQUIRED_MODULES = ('main.js',)
# main.js becomes javascript/app.js and the kit runtime lives in javascript/kit/.
RESERVED = ('app.js', 'kit', 'node_modules')


def kit_archive(destination):
    local = os.environ.get('MGU_KIT_ARCHIVE')  # Optional offline fixture; same mandatory hash.
    source = open(local, 'rb') if local else urllib.request.urlopen(KIT_URL, timeout=40)
    total = 0
    digest = hashlib.sha256()
    with source, destination.open('xb') as output:
        while True:
            chunk = source.read(128 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if total > ARCHIVE_LIMIT:
                raise RuntimeError('Public kit archive exceeds build budget')
            digest.update(chunk)
            output.write(chunk)
    if digest.hexdigest() != KIT_SHA256:
        raise RuntimeError('Public kit archive checksum differs; refusing to execute it')


def extract_kit(archive, destination):
    prefix = 'idrive7-apps-' + KIT_COMMIT + '/'
    size = count = 0
    with tarfile.open(archive, 'r:gz') as package:
        for member in package:
            if not member.name.startswith(prefix):
                continue
            name = member.name[len(prefix):]
            if not (name.startswith('kit/') or name == 'LICENSE'):
                continue
            parts = PurePosixPath(name)
            if parts.is_absolute() or '..' in parts.parts or '\\' in name:
                raise RuntimeError('Unsafe public kit path')
            if member.isdir():
                continue
            if not member.isfile() or member.size > 16 * 1024 * 1024:
                raise RuntimeError('Unsupported public kit entry')
            size += member.size
            count += 1
            if size > TREE_LIMIT or count > 4096:
                raise RuntimeError('Public kit exceeds build budget')
            target = destination.joinpath(*parts.parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with package.extractfile(member) as source, target.open('xb') as output:
                shutil.copyfileobj(source, output, 128 * 1024)


def copy_kit_tree(kit_dir, destination):
    """Development only: copy a kit tree that tools/fetch_kit.py verified."""
    kit_dir = Path(kit_dir).resolve()
    marker = kit_dir / 'KIT_COMMIT'
    if not marker.is_file() or marker.read_text(encoding='utf-8').strip() != KIT_COMMIT:
        raise SystemExit('--kit-dir needs a tree from tools/fetch_kit.py for kit ' + KIT_COMMIT[:7])
    if not (kit_dir / 'kit' / 'runtime' / 'mgu.js').is_file() or not (kit_dir / 'LICENSE').is_file():
        raise SystemExit('--kit-dir lacks kit/runtime/mgu.js or LICENSE')
    size = count = 0
    for entry in sorted((kit_dir / 'kit').rglob('*')):
        if entry.is_symlink():
            raise RuntimeError('Symlink in development kit tree')
        if entry.is_dir():
            continue
        relative = entry.relative_to(kit_dir)
        size += entry.stat().st_size
        count += 1
        if size > TREE_LIMIT or count > 4096:
            raise RuntimeError('Development kit tree exceeds build budget')
        target = destination / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(entry, target)
    shutil.copyfile(kit_dir / 'LICENSE', destination / 'LICENSE')
    print('Development kit tree: ' + str(kit_dir) + ' (Store builds always verify the archive)')


def read_json(path):
    return json.loads(Path(path).read_text(encoding='utf-8'))


def stage_app(source, target):
    """apps/<id>/{app.json,icon.png,*.js} + flat src/shared and src/frontend."""
    target.mkdir(parents=True)
    copied = {}

    def put(path, name=None):
        name = name or path.name
        if name in RESERVED:
            raise SystemExit('Reserved package name: ' + str(path.relative_to(ROOT)))
        if path.is_symlink() or not path.is_file():
            raise SystemExit('Not a regular file: ' + str(path.relative_to(ROOT)))
        if name in copied:
            raise SystemExit('Module name collision: ' + name + ' (' + copied[name] + ' and ' + str(path.relative_to(ROOT)) + ')')
        copied[name] = str(path.relative_to(ROOT))
        shutil.copyfile(path, target / name)

    for name in APP_FILES + REQUIRED_MODULES:
        if not (source / name).is_file():
            raise SystemExit('Missing ' + name + ' in ' + str(source.relative_to(ROOT)))
    for name in APP_FILES:
        put(source / name)
    for module in sorted(source.glob('*.js')):
        put(module)
    shared = ROOT / 'src' / 'shared'
    for module in sorted(shared.glob('*.js')):
        put(module)
    put(shared / 'identity.json')
    for module in sorted((ROOT / 'src' / 'frontend').glob('*.js')):
        put(module)
    return copied


def write_tgz(package, artifact):
    with artifact.open('wb') as raw, gzip.GzipFile(fileobj=raw, filename='', mode='wb', mtime=0) as zipped, \
            tarfile.open(fileobj=zipped, mode='w', format=tarfile.USTAR_FORMAT) as result:
        # Sorted by the archive path string, so the order is canonical.
        for entry in sorted(package.rglob('*'), key=lambda item: item.relative_to(package).as_posix()):
            if entry.is_symlink():
                raise RuntimeError('Symlink in frontend package')
            if not entry.is_file():
                continue
            item = tarfile.TarInfo(entry.relative_to(package).as_posix())
            item.size = entry.stat().st_size
            item.uid = item.gid = item.mtime = 0
            item.uname = item.gname = ''
            item.mode = 0o644
            with entry.open('rb') as source:
                result.addfile(item, source)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--app', required=True)
    parser.add_argument('--version', required=True)
    parser.add_argument('--source', required=True)
    parser.add_argument('--release-package', action='store_true', help='Build without a donor and omit oap-sdk; the Store supplies it on install')
    parser.add_argument('--kit-dir', help='Development only: a kit tree verified by tools/fetch_kit.py (e.g. .kit) instead of the archive')
    args = parser.parse_args()
    if hasattr(os, 'geteuid') and os.geteuid() == 0:
        raise SystemExit('Run the Store build as an unprivileged user')
    if not re.fullmatch(r'[a-z0-9][a-z0-9_-]{0,63}', args.app):
        raise SystemExit('Invalid app id')
    if not re.fullmatch(r'(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)', args.version):
        raise SystemExit('Invalid app version')
    identity = read_json(ROOT / 'src' / 'shared' / 'identity.json')
    if identity.get('appId') != args.app:
        raise SystemExit('App id differs from src/shared/identity.json appId')
    source = (ROOT / args.source).resolve()
    if source.parent != ROOT / 'apps' or (ROOT / args.source).is_symlink() or source.name != args.app:
        raise SystemExit('Expected the app folder apps/' + args.app)
    spec = read_json(source / 'app.json')
    if spec.get('id') != args.app or spec.get('version') != args.version:
        raise SystemExit('Store identity differs from app.json')
    repo = read_json(ROOT / 'mgu-repo.json')
    requires = repo.get('apps', {}).get('requires', {})
    if requires.get(identity.get('toolId')) is None:
        raise SystemExit('mgu-repo.json apps.requires lacks the runtime tool ' + str(identity.get('toolId')))
    sdk = ROOT / 'oap-sdk'
    if not args.release_package and not all((sdk / name).is_file() for name in ('index.js', 'package.json')):
        raise SystemExit('MGU Store must supply the local donor SDK with build.sdk')
    if not os.environ.get('MGU_OUT'):
        raise SystemExit('MGU_OUT must name the Store output folder')
    output = Path(os.environ['MGU_OUT']).resolve()
    output.mkdir(parents=True, exist_ok=True)
    if any(output.iterdir()):
        raise SystemExit('MGU_OUT must be empty')
    with tempfile.TemporaryDirectory(prefix='mgu-lampa-store-') as temporary:
        work = Path(temporary)
        if args.release_package:
            sdk = work / 'sdk-placeholder'
            sdk.mkdir()
            (sdk / 'index.js').write_text('/* Build placeholder; never shipped. */\n', encoding='utf-8')
            (sdk / 'package.json').write_text('{"name":"oap-sdk","version":"0.0.0"}\n', encoding='utf-8')
        if args.kit_dir:
            copy_kit_tree(args.kit_dir, work)
        else:
            archive = work / 'kit.tar.gz'
            kit_archive(archive)
            extract_kit(archive, work)
            archive.unlink()
        patch_shutdown(work / 'kit')
        fonts = ROOT / 'assets' / 'ui-fonts'
        if fonts.is_dir():
            for name in FONT_FILES:
                shutil.copyfile(fonts / name, work / 'kit' / 'runtime' / 'fonts' / ('UFL-' + name if name.endswith('.txt') else name))
        target = work / 'apps' / args.app
        stage_app(source, target)
        tool = work / 'kit' / 'tools' / 'build.py'
        sys.path.insert(0, str(tool.parent))
        module_spec = importlib.util.spec_from_file_location('store_mgu_build', tool)
        build = importlib.util.module_from_spec(module_spec)
        module_spec.loader.exec_module(build)
        build.SDK = str(sdk)
        build.APPS = str(target.parent)
        build.DIST = str(work / 'dist')
        build.build(args.app)
        package = work / 'dist' / args.app / 'source'
        javascript = package / 'javascript'
        # The kit build copies only *.js modules; the frontend also requires
        # ./identity.json (single source of the ids and paths).
        if (javascript / 'identity.json').exists():
            raise RuntimeError('identity.json already present in the package')
        shutil.copyfile(target / 'identity.json', javascript / 'identity.json')
        if not (javascript / 'kit' / 'mgu.js').read_text(encoding='utf-8').count("require('../browser_shutdown')") == 1:
            raise RuntimeError('Kit shutdown handler is not patched')
        manifest = package / 'package.json'
        metadata = json.loads(manifest.read_text(encoding='utf-8'))
        metadata['mguHmi'] = ['ID7']
        metadata['license'] = 'MIT'
        metadata['mguRequires'] = requires
        manifest.write_text(json.dumps(metadata, indent=2) + '\n', encoding='utf-8')
        if args.release_package:
            shutil.rmtree(package / 'node_modules' / 'oap-sdk')
            node_modules = package / 'node_modules'
            if node_modules.is_dir() and not any(node_modules.iterdir()):
                node_modules.rmdir()
        shutil.copyfile(work / 'LICENSE', javascript / 'kit' / 'LICENSE.idrive7-apps')
        for name in ('LICENSE', 'THIRD_PARTY_NOTICES.md'):
            if (ROOT / name).is_file():
                shutil.copyfile(ROOT / name, package / name)
        licenses = ROOT / 'licenses'
        if licenses.is_dir():
            (package / 'licenses').mkdir()
            for entry in sorted(licenses.glob('*.txt')):
                shutil.copyfile(entry, package / 'licenses' / entry.name)
        artifact = output / (args.app + '@' + args.version + '.tgz')
        write_tgz(package, artifact)
        print('Store frontend package: ' + artifact.name)


if __name__ == '__main__':
    main()
