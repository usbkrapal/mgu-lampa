"""Download and verify the pinned public idrive7-apps kit into .kit/ (development).

The kit commit and archive hash are the ones MGU Browser 0.16.1 pins
(tools/build_store.py in pllanaio/mgu-browser, MIT). The shutdown handler is
patched with tools/kit_shutdown.py exactly like the Store build does.

Usage: python3 tools/fetch_kit.py [--force]
Environment: MGU_KIT_ARCHIVE=/path/to/archive.tar.gz for offline use (same
mandatory SHA-256).
Result: .kit/kit/..., .kit/LICENSE, .kit/KIT_COMMIT
"""
import argparse
import hashlib
import os
from pathlib import Path, PurePosixPath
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


def kit_archive(destination):
    local = os.environ.get('MGU_KIT_ARCHIVE')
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
                raise RuntimeError('Public kit archive exceeds budget')
            digest.update(chunk)
            output.write(chunk)
    if digest.hexdigest() != KIT_SHA256:
        raise RuntimeError('Public kit archive checksum differs; refusing to use it')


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
                raise RuntimeError('Public kit exceeds budget')
            target = destination.joinpath(*parts.parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with package.extractfile(member) as source, target.open('xb') as output:
                shutil.copyfileobj(source, output, 128 * 1024)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--force', action='store_true', help='replace an existing .kit/')
    parser.add_argument('--dest', default=str(ROOT / '.kit'))
    args = parser.parse_args()
    dest = Path(args.dest).resolve()
    marker = dest / 'KIT_COMMIT'
    if dest.exists() and not args.force:
        if marker.is_file() and marker.read_text(encoding='utf-8').strip() == KIT_COMMIT:
            patch_shutdown(dest / 'kit')
            print('kit already present: ' + str(dest))
            return
        raise SystemExit(str(dest) + ' exists with another kit; use --force')
    with tempfile.TemporaryDirectory(prefix='mgu-lampa-kit-') as temporary:
        work = Path(temporary)
        archive = work / 'kit.tar.gz'
        kit_archive(archive)
        tree = work / 'tree'
        tree.mkdir()
        extract_kit(archive, tree)
        if not (tree / 'kit' / 'runtime' / 'mgu.js').is_file() or not (tree / 'LICENSE').is_file():
            raise RuntimeError('Public kit archive lacks kit/runtime/mgu.js or LICENSE')
        patch_shutdown(tree / 'kit')
        (tree / 'KIT_COMMIT').write_text(KIT_COMMIT + '\n', encoding='utf-8')
        if dest.exists():
            shutil.rmtree(dest)
        shutil.move(str(tree), str(dest))
    print('kit ' + KIT_COMMIT[:7] + ' verified and patched into ' + str(dest))


if __name__ == '__main__':
    main()
