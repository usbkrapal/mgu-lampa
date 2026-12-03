"""Build the native helpers of the mgu-lampa runtime tool.

Fork of pllanaio/mgu-browser release/native_build.py (MIT, Copyright (c) 2026
Leon Pllana and contributors; see THIRD_PARTY_NOTICES.md). Changes: all
helpers are always compiled from this repository (no reuse of published
binaries), output names carry the lampa- prefix, native/paths.h must match
src/shared/identity.json, and the N-API modules and libjpeg are built/copied
here as well.

Linux x86_64 (Debian 12) build host only:
    apt-get install python3 nodejs libnode-dev gcc patchelf libjpeg62-turbo-dev dpkg-dev binutils
The static launchers use Debian's musl-dev 1.2.3-1, size/SHA-256 pinned and
unpacked into a private sysroot (no root, no musl-tools needed):
    python3 release/native_build.py --out /path/to/empty-native-sysroot
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import urllib.request

MUSL_URL = 'https://deb.debian.org/debian/pool/main/m/musl/musl-dev_1.2.3-1_amd64.deb'
MUSL_SHA256 = '7c34f29a0c1aa12f6da1d25ed6de6fe6bbd9e048ee76b3dcb88c5e51fb65507f'
MUSL_SIZE = 587336
FIRMWARE_LOADER = '/lib/ld-linux-x86-64.so.2'
# native source -> packaged file (relative to files/)
STATIC = {'backend_launch.c': 'lampa-backend-launch', 'browser_launch.c': 'lampa-browser-launch'}
NAPI = {'peer_uid.c': 'backend/peer_uid.node', 'jpeg_frame.c': 'backend/jpeg_frame.node'}
AUDIO = ('audio_bridge.c', 'lampa-audio-bridge')
LIBJPEG = Path('/usr/lib/x86_64-linux-gnu/libjpeg.so.62')
LIBJPEG_COPYRIGHT = Path('/usr/share/doc/libjpeg62-turbo/copyright')


def sha(file):
    return hashlib.sha256(Path(file).read_bytes()).hexdigest()


def run(args, **kwargs):
    return subprocess.check_output([str(a) for a in args], text=True, **kwargs).strip()


def prepare_sysroot(output, archive=None):
    output = Path(output).resolve()
    output.mkdir(parents=True, exist_ok=True)
    if any(output.iterdir()):
        raise RuntimeError('Native sysroot output must be empty')
    if archive is None:
        archive = output / 'musl-dev.deb'
        with urllib.request.urlopen(MUSL_URL, timeout=40) as source, archive.open('xb') as target:
            target.write(source.read(MUSL_SIZE + 1))
    archive = Path(archive).resolve()
    if archive.stat().st_size != MUSL_SIZE or sha(archive) != MUSL_SHA256:
        raise RuntimeError('Pinned Debian musl development archive differs')
    run(['dpkg-deb', '-x', archive, output])
    record = {'package': 'musl-dev', 'version': '1.2.3-1', 'sourcePackage': 'musl',
              'url': MUSL_URL, 'sha256': MUSL_SHA256, 'size': MUSL_SIZE,
              'verification': 'SHA-256 pinned from Debian signed bookworm Packages index'}
    (output / 'toolchain-input.json').write_text(json.dumps(record, indent=2) + '\n')
    return record


def musl_specs(sysroot, work):
    sysroot = Path(sysroot).resolve()
    record = json.loads((sysroot / 'toolchain-input.json').read_text())
    if record.get('sha256') != MUSL_SHA256 or record.get('version') != '1.2.3-1':
        raise RuntimeError('Unexpected native sysroot provenance')
    text = (sysroot / 'usr/lib/x86_64-linux-musl/musl-gcc.specs').read_text()
    text = text.replace('/usr/include/x86_64-linux-musl', str(sysroot / 'usr/include/x86_64-linux-musl'))
    text = text.replace('/usr/lib/x86_64-linux-musl', str(sysroot / 'usr/lib/x86_64-linux-musl'))
    output = Path(work) / 'musl-local.specs'
    output.write_text(text)
    return output, record


def audit_elf(file, kind):
    """kind: 'static' (launchers), 'audio' (stock glibc <= 2.27), 'napi' (shared object)."""
    file = Path(file)
    header = run(['readelf', '-h', file])
    if 'ELF64' not in header or 'Advanced Micro Devices X86-64' not in header:
        raise RuntimeError('Native helper must be Linux x86_64 ELF64: ' + file.name)
    program = run(['readelf', '-lW', file])
    dynamic = run(['readelf', '-dW', file])
    versions = run(['readelf', '--dyn-syms', '--wide', file])
    required = sorted(set(re.findall(r'GLIBC_(\d+(?:\.\d+)+)', versions)), key=lambda v: tuple(map(int, v.split('.'))))
    needed = re.findall(r'\(NEEDED\).*?\[([^\]]+)\]', dynamic)
    interpreters = re.findall(r'Requesting program interpreter: ([^\]]+)\]', program)
    if kind == 'static':
        if needed or interpreters or required:
            raise RuntimeError('Launcher must be fully static: ' + file.name)
    elif kind == 'audio':
        if interpreters != [FIRMWARE_LOADER]:
            raise RuntimeError('Audio bridge must use the stock MGU interpreter')
        if any(tuple(map(int, v.split('.'))) > (2, 27) for v in required):
            raise RuntimeError('Audio bridge imports newer than headunit GLIBC 2.27')
        if not needed or any(n not in ('libc.so.6', 'libdl.so.2', 'libpthread.so.0', 'libm.so.6') for n in needed):
            raise RuntimeError('Unexpected audio bridge shared-library dependency')
        if 'libdl.so.2' not in needed:
            raise RuntimeError('Audio bridge must load stock libdl explicitly for pre-2.34 glibc')
        if '(RPATH)' in dynamic or '(RUNPATH)' in dynamic:
            raise RuntimeError('Audio bridge cannot inherit a private library path')
    elif kind == 'napi':
        if interpreters:
            raise RuntimeError('N-API module must be a shared object: ' + file.name)
        if any(tuple(map(int, v.split('.'))) > (2, 27) for v in required):
            raise RuntimeError('N-API module imports newer than headunit GLIBC 2.27: ' + file.name)
    else:
        raise ValueError(kind)
    return {'sha256': sha(file), 'size': file.stat().st_size, 'kind': kind,
            'interpreter': interpreters[0] if interpreters else None,
            'needed': needed, 'glibcVersions': required}


def check_paths_header(root):
    """native/paths.h must be the current output of tools/gen_paths.js."""
    subprocess.check_call(['node', str(Path(root) / 'tools/gen_paths.js'), '--check'])


def build_native(root, files, work, sysroot):
    root, files, work = Path(root).resolve(), Path(files), Path(work)
    check_paths_header(root)
    specs, toolchain = musl_specs(sysroot, work)
    native = root / 'native'
    common = ['-O2', '-Wall', '-Wextra', '-Werror', '-ffile-prefix-map=' + str(root) + '=.', '-I' + str(native)]
    records = {}
    flags_by_output = {}
    static_flags = ['-specs=' + str(specs), '-static'] + common
    for source, name in sorted(STATIC.items()):
        out = files / name
        out.parent.mkdir(parents=True, exist_ok=True)
        run(['gcc'] + static_flags + [native / source, '-o', out])
        out.chmod(0o755)
        records[name] = audit_elf(out, 'static')
        flags_by_output[name] = (source, static_flags)
    for source, name in sorted(NAPI.items()):
        out = files / name
        out.parent.mkdir(parents=True, exist_ok=True)
        flags = ['-shared', '-fPIC', '-DNAPI_VERSION=3', '-I/usr/include/node'] + common
        link = ['-ljpeg', '-Wl,-rpath,$ORIGIN/codec'] if source == 'jpeg_frame.c' else []
        run(['gcc'] + flags + [native / source] + link + ['-o', out])
        out.chmod(0o644)
        records[name] = audit_elf(out, 'napi')
        flags_by_output[name] = (source, flags + link)
    source, name = AUDIO
    out = files / name
    audio_flags = common + ['-Wl,--dynamic-linker=' + FIRMWARE_LOADER, '-Wl,--wrap=__libc_start_main']
    audio_link = ['-Wl,--no-as-needed', '-l:libdl.so.2', '-Wl,--as-needed']
    run(['gcc'] + audio_flags + [native / source] + audio_link + ['-o', out])
    out.chmod(0o755)
    records[name] = audit_elf(out, 'audio')
    flags_by_output[name] = (source, audio_flags + audio_link)
    for name, (source, flags) in flags_by_output.items():
        records[name].update({'source': 'native/' + source, 'sourceSha256': sha(native / source),
                              'compilerFlags': [f.replace(str(specs), '<verified-musl-specs>').replace(str(root), '.') for f in flags]})
    codec = files / 'backend/codec'
    codec.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(LIBJPEG, codec / 'libjpeg.so.62')
    shutil.copyfile(LIBJPEG_COPYRIGHT, codec / 'COPYRIGHT.libjpeg-turbo')
    candidates = [Path(sysroot) / 'usr/share/doc/musl-dev/copyright', Path(sysroot) / 'usr/share/doc/musl/copyright',
                  Path('/usr/share/doc/musl-dev/copyright'), Path('/usr/share/doc/musl/copyright')]
    musl_copyright = next((c for c in candidates if c.is_file() and not c.is_symlink()), None)
    if musl_copyright is None:
        raise RuntimeError('musl copyright notice not found; install musl-dev or keep the sysroot docs')
    shutil.copyfile(musl_copyright, files / 'LICENSE.musl')
    return {'compiler': run(['gcc', '--version']).splitlines()[0],
            'binutils': run(['readelf', '--version']).splitlines()[0],
            'muslInput': toolchain, 'pathsH': sha(native / 'paths.h'), 'helpers': records}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--out', required=True, type=Path)
    parser.add_argument('--archive', type=Path, help='Optional offline copy; the same SHA-256/size pin is required')
    args = parser.parse_args()
    print(json.dumps(prepare_sysroot(args.out, args.archive), indent=2))


if __name__ == '__main__':
    main()
