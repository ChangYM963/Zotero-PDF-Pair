"""Build local release assets from a production XPI; never publish or read user prefs."""
from pathlib import Path
import argparse
import hashlib
import io
import json
import re
import shutil
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'addon' / 'managed' / 'server'))
from utils.locked_dependencies import read_lock
PACKAGE = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))
VERSION = PACKAGE['version']
NAME = 'zotero-pdf-pair-' + VERSION
FOLDERS = ['addon', 'src', 'test', 'scripts', 'typings', 'vendor-source', '.github', 'docs']
FILES = ['package.json', 'package-lock.json', 'tsconfig.json', 'zotero-plugin.config.ts',
         'eslint.config.mjs', 'README.md', 'NOTICE.md', 'CHANGELOG.md', 'LICENSE',
         '.gitignore', '.prettierignore', '.gitattributes', '.env.example', 'update.json']
SECRETS = [rb'\bsk-(?:proj-)?[a-zA-Z0-9_-]{28,}', rb'\bAIza[0-9A-Za-z_-]{30,}',
           rb'\bgh[pousr]_[0-9A-Za-z]{30,}', rb'-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----']
PRIVATE = [rb'[A-Za-z]:[/\\]+Users[/\\]+(?!Public\b|Default\b)[^/\\\r\n"<>]+']

def digest(data):
    return hashlib.sha256(data).hexdigest()

def audit_blob(label, data, depth=0):
    if any(re.search(p, data) for p in SECRETS):
        raise ValueError('Possible credential in ' + label + ' (value withheld)')
    if any(re.search(p, data) for p in PRIVATE):
        raise ValueError('Personal home path in ' + label + ' (value withheld)')
    if data[:4] == b'PK\x03\x04':
        if depth > 4:
            raise ValueError('Unexpected archive nesting in ' + label)
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            if z.testzip():
                raise ValueError('Corrupt archive: ' + label)
            for n in z.namelist():
                audit_blob(label + '!' + n, z.read(n), depth + 1)

def validate_xpi(path):
    data = path.read_bytes()
    audit_blob(path.name, data)
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        manifest = json.loads(z.read('manifest.json'))
        assert manifest['version'] == VERSION
        assert manifest['name'] == 'Zotero PDF Pair'
        assert manifest['author'] == 'Yiming Chang'
        assert manifest['homepage_url'] == 'https://changym963.github.io/'
        assert manifest['applications']['zotero']['id'] == PACKAGE['config']['addonID']
        assert manifest['applications']['zotero']['update_url'] == 'https://raw.githubusercontent.com/ChangYM963/Zotero-PDF-Pair/main/update.json'
        names = z.namelist()
        bundle = z.read('content/scripts/zotero-pdf-pair.js').decode('utf-8')
        for obsolete in ('zotero://plugin', 'zotero://ztoolkit-debug', 'AddonManager.getInstallForURL'):
            assert obsolete not in bundle, 'Obsolete toolkit entry point in production bundle'
        for engine in ('server', 'next', 'legacy'):
            relative = 'managed/server/requirements-' + engine + '.lock'
            locked = ROOT / 'addon' / relative
            assert read_lock(locked), 'Empty dependency lock'
            assert z.read(relative) == locked.read_bytes(), 'Stale dependency lock'
        extraction = json.loads(z.read('managed/server-files.json'))
        actual = sorted(n.removeprefix('managed/server/') for n in names
                        if n.startswith('managed/server/') and not n.endswith('/'))
        assert sorted(extraction) == actual, 'Incomplete managed extraction manifest'
        launch = z.read('content/scripts/ondemand.js').decode('utf-8')
        assert '--with-requirements' not in launch
        assert 'managed_bootstrap.py' in launch and '3.12.13' in launch
        for n in names:
            assert not any(p in n.split('/') for p in ('.git', '.scaffold', 'node_modules', '__pycache__', 'profile'))
            assert not n.endswith(('.log', '.pyc', '.map'))
        for p in ['content/preferences.xhtml', 'managed/server/index.html']:
            body = z.read(p).decode('utf-8')
            assert 'https://changym963.github.io/' in body
            assert not any(s in body for s in ('guaguastandup', 'zerolfl', 'Star it on GitHub', '实验版', 'QQ 交流群'))
        for p in ['LICENSE.txt', 'NOTICE.txt', 'managed/PDF2zh-LICENSE.txt', 'content/highlight-lexicon-LICENSE.txt', 'licenses/zotero-plugin-toolkit-MIT.txt', 'licenses/material-symbols-Apache-2.0.txt']:
            assert len(z.read(p)) > 100
        for entry in json.loads(z.read('managed/release-files.json')):
            assert digest(z.read('managed/server/' + entry['path'])) == entry['sha256']
        # All production resources must match this source tree. Build-manifest,
        # generated locale/pref files and compiled JS are handled above/by tests.
        for p in (ROOT/'addon').rglob('*'):
            if not p.is_file() or '__pycache__' in p.parts or p.suffix == '.pyc':
                continue
            rel = p.relative_to(ROOT/'addon').as_posix()
            if rel.startswith('locale/') and rel.endswith('.ftl'):
                rel = str(Path(rel).with_name(PACKAGE['config']['addonRef'] + '-' + p.name)).replace('\\', '/')
                expected = re.sub(r'^([A-Za-z][\w-]*)(?=\s*=)', PACKAGE['config']['addonRef'] + r'-\1', p.read_text(encoding='utf-8'), flags=re.M)
                normalize = lambda t: '\n'.join(line.rstrip() for line in t.replace('\r\n', '\n').splitlines() if line.strip())
                assert normalize(z.read(rel).decode('utf-8')) == normalize(expected), 'Stale locale: ' + rel
                continue
            if b'__' in p.read_bytes() and rel in ('bootstrap.js', 'content/preferences.xhtml', 'manifest.json'):
                continue
            if rel == 'prefs.js':
                continue
            assert z.read(rel) == p.read_bytes(), 'Stale bundled resource: ' + rel
    return data

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--xpi', type=Path, help='Frozen production XPI already tested in Zotero')
    parser.add_argument('--output', type=Path, default=ROOT/'dist')
    args = parser.parse_args()
    candidates = [args.xpi] if args.xpi else list((ROOT/'.scaffold/build').glob('*.xpi'))
    if len(candidates) != 1:
        raise SystemExit('Build one production XPI first, or pass --xpi.')
    data = validate_xpi(candidates[0])
    update = {'addons': {PACKAGE['config']['addonID']: {'updates': [{
        'version': VERSION,
        'update_link': f'https://github.com/ChangYM963/Zotero-PDF-Pair/releases/download/v{VERSION}/{NAME}.xpi',
        'update_hash': 'sha256:' + digest(data),
        'applications': {'zotero': {'strict_min_version': '10.0.6', 'strict_max_version': '10.0.*'}}
    }]}}}
    (ROOT/'update.json').write_text(json.dumps(update, indent=2)+'\n', encoding='utf-8')
    paths = [ROOT / name for name in FILES]
    for folder in FOLDERS:
        paths.extend(p for p in (ROOT/folder).rglob('*') if p.is_file()
                     and '__pycache__' not in p.parts and p.suffix not in ('.pyc', '.log'))
    for p in paths:
        audit_blob(p.relative_to(ROOT).as_posix(), p.read_bytes())
    args.output.mkdir(parents=True, exist_ok=True)
    xpi = args.output/(NAME+'.xpi')
    xpi.write_bytes(data)
    archive = args.output/(NAME+'-source.zip')
    with zipfile.ZipFile(archive, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for p in sorted(paths):
            z.write(p, NAME+'/'+p.relative_to(ROOT).as_posix())
    with zipfile.ZipFile(archive) as z:
        assert z.testzip() is None
    sums = args.output/(NAME+'-SHA256SUMS.txt')
    sums.write_text(''.join(digest(p.read_bytes())+'  '+p.name+'\n' for p in [xpi, archive]), encoding='utf-8')
    for p in (xpi, archive, sums):
        print(p.name + ': ' + str(p.stat().st_size) + ' bytes')
    print('Archive integrity, metadata, privacy patterns, branding, licenses and bundled resource hashes passed.')

if __name__ == '__main__':
    main()
