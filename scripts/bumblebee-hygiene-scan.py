#!/usr/bin/env python3
"""Run the weekly package inventory and verify zero findings with a control."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time


ROOT = Path(__file__).resolve().parent.parent


def scan(binary, catalog):
    with tempfile.TemporaryFile(mode='w+', encoding='utf-8') as output:
        subprocess.run(
            [str(binary), 'scan', '--profile', 'baseline', '--exposure-catalog', str(catalog)],
            stdout=output, check=True, timeout=15,
        )
        output.seek(0)
        package = summary = None
        findings = []
        for line in output:
            row = json.loads(line)
            kind = row.get('record_type')
            if kind == 'scan_summary':
                summary = row
            elif kind == 'finding':
                findings.append(row)
            elif kind == 'package' and package is None:
                if all(isinstance(row.get(key), str) and row[key] for key in ('ecosystem', 'package_name', 'version')):
                    package = row
        if not summary or summary.get('status') != 'complete':
            raise RuntimeError('Bumblebee did not report a complete scan')
        return package, findings


def verify_catalog(binary, real_catalog, package):
    if not package:
        raise RuntimeError('Bumblebee has no installed package for a positive control')
    schema = None
    for path in sorted(real_catalog.glob('*.json')):
        with path.open(encoding='utf-8') as stream:
            schema = json.load(stream).get('schema_version')
        if schema:
            break
    if not schema:
        raise RuntimeError('Missing Bumblebee catalog schema version')
    control = {
        'schema_version': schema,
        'entries': [{
            'id': 'SYNTH-1', 'name': 'synthetic control', 'ecosystem': package['ecosystem'],
            'package': package['package_name'], 'versions': [package['version']], 'severity': 'low',
            'source': 'synthetic',
        }],
    }
    with tempfile.TemporaryDirectory(prefix='marveen-bumblebee-') as tmp:
        (Path(tmp) / 'synthetic.json').write_text(json.dumps(control), encoding='utf-8')
        _, findings = scan(binary, tmp)
    if not findings:
        raise RuntimeError('Bumblebee positive control returned no findings; scan is unverified')


def save_result(root, status, **fields):
    store = root / 'store'
    store.mkdir(mode=0o700, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=store, delete=False) as out:
        temp = Path(out.name)
        try:
            json.dump({'timestamp': int(time.time()), 'status': status, **fields}, out, ensure_ascii=False)
            out.write('\n')
            out.close()
            temp.replace(store / 'bumblebee-last-scan.json')
        finally:
            temp.unlink(missing_ok=True)


def run(root=ROOT, home=None, notify=None):
    home = home or Path.home()
    binary = home / '.local/bin/bumblebee'
    if not os.access(binary, os.X_OK) or not binary.is_file():
        save_result(root, 'skipped', reason='bumblebee binary missing')
        return 0
    catalog = home / '.claude/tools/bumblebee-threat-intel'
    if not any(catalog.glob('*.json')):
        catalog = root / 'seed-scheduled-tasks/bumblebee-hygiene-scan/threat-intel'
    try:
        if not any(catalog.glob('*.json')):
            raise RuntimeError('No Bumblebee threat catalogs found')
        package, findings = scan(binary, catalog)
        if not findings:
            verify_catalog(binary, catalog, package)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        save_result(root, 'unverified', reason=str(error))
        print(error, file=sys.stderr)
        return 1
    save_result(root, 'complete', findingCount=len(findings))
    if findings:
        # Allow only the package identity in the alert. Raw scan records can
        # contain local paths and extension metadata.
        details = []
        for row in findings[:10]:
            identity = ' '.join(str(row.get(key) or '') for key in ('ecosystem', 'package_name', 'version')).strip()
            if identity:
                details.append(identity.replace('\n', ' ')[:140])
        text = f'Bumblebee: {len(findings)} supply-chain finding(s)'
        if details:
            text += '\n' + '\n'.join(details)
        if notify is not None:
            return notify(text)
        return subprocess.run(['bash', str(root / 'scripts/notify.sh'), text], check=False, timeout=10).returncode
    return 0


if __name__ == '__main__':
    sys.exit(run())
