"""Prepare and publish an mgu-lampa Store release on GitHub Releases.

Fork of pllanaio/mgu-browser release/publish.py (MIT, Copyright (c) 2026 Leon
Pllana and contributors; see THIRD_PARTY_NOTICES.md), reduced to this repo:
one runtime tool (mgu-lampa) and one app (lampa), schema-2 catalog.

    prepare  --out DIR --commit SHA     writes catalog.json, SHA256SUMS and
                                        publication-build.json next to the
                                        built artifacts (offline, no network)
    publish  --out DIR --tag vX.Y.Z     uploads to a draft release, verifies
                                        every download, publishes it, and only
                                        then switches catalog.json in the
                                        "catalog" release (previous kept)

Rules (B/release/README.md): published version bytes are never replaced;
drafts and prereleases are ignored by the Store; "@" is "%40" in URLs; the
app artifact is built with --release-package (no node_modules/oap-sdk).
Nothing here runs from release/build.py; only .github/workflows/release.yml
(on a pushed v* tag) or a maintainer invokes "publish".
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile
import time
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[1]
REPOSITORY = 'usbkrapal/mgu-lampa'
OWNER = REPOSITORY.split('/')[0]
SEMVER = re.compile(r'(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)')
ASSET_NAME = re.compile(r'[a-zA-Z0-9_@.\-]+')


def sha(file):
    return hashlib.sha256(Path(file).read_bytes()).hexdigest()


def run(args, check=True):
    result = subprocess.run([str(a) for a in args], text=True, capture_output=True)
    if check and result.returncode:
        raise RuntimeError('Command failed: ' + ' '.join(str(a) for a in args[:4]) + '\n' + result.stderr.strip())
    return result


def api(endpoint, method='GET', body=None):
    args = ['gh', 'api', '--method', method, endpoint]
    if body is None:
        return json.loads(run(args).stdout)
    with tempfile.TemporaryDirectory(prefix='mgu-api-body-') as work:
        file = Path(work) / 'request.json'
        file.write_text(json.dumps(body))
        return json.loads(run(args + ['--input', file]).stdout)


def download_url(tag, name):
    return 'https://github.com/' + REPOSITORY + '/releases/download/' + tag + '/' + quote(name, safe='')


def identity():
    return json.loads((ROOT / 'src/shared/identity.json').read_text())


def app_row(ident, version, file, tag):
    """Catalog row of the app, from apps/<appId>/app.json and mgu-repo.json."""
    manifest = json.loads((ROOT / 'apps' / ident['appId'] / 'app.json').read_text())
    repo = json.loads((ROOT / 'mgu-repo.json').read_text())
    if manifest.get('id') != ident['appId'] or manifest.get('version') != version:
        raise RuntimeError('app.json id/version differ from identity/release')
    requires = repo['apps']['requires']
    if requires.get(ident['toolId']) != version:
        raise RuntimeError('mgu-repo.json must require the runtime tool of the same version')
    with tarfile.open(file) as archive:
        if any(m.name.startswith(('node_modules/oap-sdk/', 'package/node_modules/oap-sdk/')) for m in archive):
            raise RuntimeError('Proprietary SDK cannot be published')
    return {'id': ident['appId'], 'kind': 'app', 'version': version, 'title': manifest['title'],
            'description': manifest.get('description', ''), 'mguHmi': ['ID7'], 'requires': requires,
            'artifact': {'name': file.name, 'size': file.stat().st_size, 'sha256': sha(file), 'url': download_url(tag, file.name)},
            'uninstallable': True, 'author': OWNER}


def prepare(output, version, commit):
    if not SEMVER.fullmatch(version):
        raise RuntimeError('Version must be x.y.z')
    if not re.fullmatch('[0-9a-f]{40}', commit):
        raise RuntimeError('A full 40-hex source commit is required')
    ident = identity()
    tag = 'v' + version
    provenance = json.loads((output / 'runtime-provenance.json').read_text())
    if provenance.get('version') != version:
        raise RuntimeError('Runtime provenance names another version')
    built = provenance.get('builtNative') or {}
    if built.get('prebuilt') or not built.get('helpers'):
        raise RuntimeError('Only a release built with --native-sysroot can be published')
    runtime = output / (ident['toolId'] + '@' + version + '.tgz')
    with tarfile.open(runtime) as archive:
        manifest = json.load(archive.extractfile('component.json'))
        if manifest['id'] != ident['toolId'] or manifest['version'] != version:
            raise RuntimeError('Unexpected runtime identity')
        if archive.extractfile('files/build-provenance.json').read() != (output / 'runtime-provenance.json').read_bytes():
            raise RuntimeError('Packaged native provenance differs')
        for name, record in built['helpers'].items():
            if hashlib.sha256(archive.extractfile('files/' + name).read()).hexdigest() != record['sha256']:
                raise RuntimeError('Packaged helper differs from compiler output: ' + name)
    components = json.loads((output / 'components.json').read_text())
    tool_row = next(c for c in components if c['id'] == ident['toolId'])
    if tool_row['artifact']['sha256'] != sha(runtime):
        raise RuntimeError('components.json differs from the runtime artifact')
    tool_row = dict(tool_row)
    tool_row['artifact'] = dict(tool_row['artifact'], url=download_url(tag, runtime.name))
    rows = [tool_row]
    names = [runtime.name, 'runtime-provenance.json']
    app = output / (ident['appId'] + '@' + version + '.tgz')
    if app.is_file():
        rows.append(app_row(ident, version, app, tag))
        names.insert(0, app.name)
    catalog = {'schema': 2, 'components': rows, 'commit': commit}
    (output / 'catalog.json').write_text(json.dumps(catalog, indent=2, ensure_ascii=False) + '\n')
    names.append('catalog.json')
    assets = [{'name': n, 'size': (output / n).stat().st_size, 'sha256': sha(output / n)} for n in names]
    (output / 'SHA256SUMS').write_text(''.join(a['sha256'] + '  ' + a['name'] + '\n' for a in assets))
    record = {'repository': REPOSITORY, 'sourceCommit': commit, 'version': version, 'tag': tag, 'assets': assets}
    (output / 'publication-build.json').write_text(json.dumps(record, indent=2) + '\n')
    print('Prepared ' + ', '.join(names))
    return record


def verify(output):
    record = json.loads((output / 'publication-build.json').read_text())
    for asset in record['assets']:
        name = asset['name']
        if not ASSET_NAME.fullmatch(name):
            raise RuntimeError('Unsafe release asset name')
        file = output / name
        if file.stat().st_size != asset['size'] or sha(file) != asset['sha256']:
            raise RuntimeError('Built asset changed after preparation: ' + name)
    expected = ''.join(a['sha256'] + '  ' + a['name'] + '\n' for a in record['assets'])
    if (output / 'SHA256SUMS').read_text() != expected:
        raise RuntimeError('Checksum manifest differs from the prepared build')
    return record, record['assets'] + [{'name': 'SHA256SUMS', 'sha256': sha(output / 'SHA256SUMS')}]


def upload_asset(release_id, file, name=None):
    name = name or file.name
    url = 'https://uploads.github.com/repos/' + REPOSITORY + '/releases/' + str(release_id) + '/assets?name=' + quote(name, safe='')
    return json.loads(run(['gh', 'api', url, '--method', 'POST', '--input', file,
                           '--header', 'Content-Type: application/octet-stream']).stdout)


def check_download(asset, expected):
    with tempfile.TemporaryDirectory(prefix='mgu-asset-check-') as work:
        file = Path(work) / 'asset'
        with file.open('wb') as target:
            result = subprocess.run(['gh', 'api', 'repos/' + REPOSITORY + '/releases/assets/' + str(asset['id']),
                                     '--header', 'Accept: application/octet-stream'], stdout=target, stderr=subprocess.PIPE)
        if result.returncode:
            raise RuntimeError('Asset download failed: ' + result.stderr.decode('utf-8', 'replace'))
        if sha(file) != expected:
            raise RuntimeError('Uploaded asset differs: ' + asset['name'])


def find_release(tag):
    result = run(['gh', 'api', '--paginate', 'repos/' + REPOSITORY + '/releases?per_page=100',
                  '--jq', '.[] | select(.tag_name == ' + json.dumps(tag) + ')']).stdout.strip()
    return json.loads(result.splitlines()[0]) if result else None


def check_tag(tag, commit):
    obj = api('repos/' + REPOSITORY + '/git/ref/tags/' + tag)['object']
    if obj['type'] == 'tag':
        obj = api('repos/' + REPOSITORY + '/git/tags/' + obj['sha'])['object']
    if obj['type'] != 'commit' or obj['sha'] != commit:
        raise RuntimeError('Tag ' + tag + ' does not point at the prepared source commit')


def switch_catalog(output, version):
    """Upload the new catalog under a pending name, then swap names; keep the old one."""
    new_hash = sha(output / 'catalog.json')
    try:
        catalog_release = api('repos/' + REPOSITORY + '/releases/tags/catalog')
    except RuntimeError as error:
        if 'HTTP 404' not in str(error):
            raise
        catalog_release = api('repos/' + REPOSITORY + '/releases', 'POST',
                              {'tag_name': 'catalog', 'name': 'Store catalog', 'body': 'MGU Store schema-2 catalog (catalog.json).', 'draft': False})
    active = next((a for a in catalog_release['assets'] if a['name'] == 'catalog.json'), None)
    if active is not None:
        try:
            check_download(active, new_hash)
            print('Store catalog already matches the prepared build')
            return
        except RuntimeError:
            pass
    pending_name = 'catalog-' + version + '.pending.json'
    pending = next((a for a in catalog_release['assets'] if a['name'] == pending_name), None)
    if pending is None:
        pending = upload_asset(catalog_release['id'], output / 'catalog.json', pending_name)
    check_download(pending, new_hash)
    if active is None:
        api('repos/' + REPOSITORY + '/releases/assets/' + str(pending['id']), 'PATCH', {'name': 'catalog.json'})
        return
    backup_name = 'catalog-before-' + version + '.json'
    if any(a['name'] == backup_name for a in catalog_release['assets']):
        raise RuntimeError('Catalog backup name already exists; refusing an overwrite')
    api('repos/' + REPOSITORY + '/releases/assets/' + str(active['id']), 'PATCH', {'name': backup_name})
    try:
        renamed = api('repos/' + REPOSITORY + '/releases/assets/' + str(pending['id']), 'PATCH', {'name': 'catalog.json'})
        check_download(renamed, new_hash)
    except Exception:
        try:
            api('repos/' + REPOSITORY + '/releases/assets/' + str(pending['id']), 'PATCH', {'name': pending_name})
        finally:
            api('repos/' + REPOSITORY + '/releases/assets/' + str(active['id']), 'PATCH', {'name': 'catalog.json'})
        raise


def publish(output, tag):
    record, assets = verify(output)
    if record['tag'] != tag:
        raise RuntimeError('Prepared build is for ' + record['tag'])
    check_tag(tag, record['sourceCommit'])
    current = find_release(tag)
    if current is None:
        current = api('repos/' + REPOSITORY + '/releases', 'POST',
                      {'tag_name': tag, 'target_commitish': record['sourceCommit'], 'draft': True,
                       'name': 'Lampa ' + record['version'] + ' (experimental)',
                       'body': 'Lampa for BMW iDrive 7 (MGU Store). Experimental. Lampa content is not included.'})
    if current['prerelease']:
        raise RuntimeError('Existing version is a prerelease')
    expected = {a['name']: a for a in assets}
    existing = {a['name']: a for a in current['assets']}
    if any(name not in expected for name in existing):
        raise RuntimeError('Existing version has unexpected assets; no overwrite allowed')
    for name, item in sorted(expected.items()):
        if name in existing:
            asset = existing[name]
        else:
            if not current['draft']:
                raise RuntimeError('Refusing to change a published version')
            asset = upload_asset(current['id'], output / name)
        check_download(asset, item['sha256'])
    if current['draft']:
        current = api('repos/' + REPOSITORY + '/releases/' + str(current['id']), 'PATCH', {'draft': False, 'make_latest': 'true'})
    for attempt in range(5):
        current = api('repos/' + REPOSITORY + '/releases/' + str(current['id']))
        if not current['draft']:
            break
        time.sleep(0.5 * (attempt + 1))
    else:
        raise RuntimeError('Versioned release was not published; Store catalog unchanged')
    switch_catalog(output, record['version'])
    print('Published ' + tag + '; Store catalog switched last')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('operation', choices=['prepare', 'publish'])
    parser.add_argument('--out', required=True, type=Path)
    parser.add_argument('--version')
    parser.add_argument('--commit')
    parser.add_argument('--tag')
    args = parser.parse_args()
    output = args.out.resolve()
    if args.operation == 'prepare':
        version = args.version or json.loads((ROOT / 'package.json').read_text())['version']
        prepare(output, version, args.commit or run(['git', '-C', ROOT, 'rev-parse', 'HEAD']).stdout.strip())
    else:
        if not args.tag:
            parser.error('--tag is required for publish')
        publish(output, args.tag)


if __name__ == '__main__':
    main()
