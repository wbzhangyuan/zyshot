#!/usr/bin/env python3
"""校验发布版本号在 Cargo.toml、Cargo.lock、tauri.conf.json 与 Git Tag 间保持一致。"""
import argparse
import json
import os
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parent.parent
SEMVER_RE = re.compile(r'^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$')


def parse_cargo_toml(path: Path):
    text = path.read_text(encoding='utf-8')
    in_package = False
    name = ''
    version = ''
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith('#'):
            continue
        if line.startswith('['):
            in_package = (line == '[package]')
            continue
        if not in_package:
            continue
        m_name = re.match(r'^name\s*=\s*"([^"]+)"', line)
        if m_name:
            name = m_name.group(1).strip()
        m_ver = re.match(r'^version\s*=\s*"([^"]+)"', line)
        if m_ver:
            version = m_ver.group(1).strip()
    return name, version


def parse_cargo_lock_version(path: Path, package_name: str):
    text = path.read_text(encoding='utf-8')
    blocks = text.split('[[package]]')
    for block in blocks[1:]:
        m_name = re.search(r'^name\s*=\s*"([^"]+)"', block, re.MULTILINE)
        if not m_name or m_name.group(1).strip() != package_name:
            continue
        m_ver = re.search(r'^version\s*=\s*"([^"]+)"', block, re.MULTILINE)
        return m_ver.group(1).strip() if m_ver else ''
    return ''


def parse_package_macos_app_id(path: Path):
    text = path.read_text(encoding='utf-8')
    m = re.search(r"^APP_ID\s*=\s*['\"]([^'\"]+)['\"]", text, re.MULTILINE)
    return m.group(1).strip() if m else ''


def resolve_tag_name(env=None):
    env = env if env is not None else os.environ
    if env.get('GITHUB_REF_TYPE') == 'tag' and env.get('GITHUB_REF_NAME'):
        return str(env['GITHUB_REF_NAME']).strip()
    ref = str(env.get('GITHUB_REF') or '').strip()
    if ref.startswith('refs/tags/'):
        return ref[len('refs/tags/'):]
    return ''


def verify_release_version(root: Path = ROOT, env=None, require_release_notes: bool = False):
    env = env if env is not None else os.environ
    errors = []

    pkg_name, cargo_version = parse_cargo_toml(root / 'Cargo.toml')
    if not pkg_name:
        errors.append('Cargo.toml is missing [package].name')
    if not SEMVER_RE.match(cargo_version):
        errors.append(f'Cargo.toml has an invalid version: {cargo_version!r}')

    tauri_conf = json.loads((root / 'tauri.conf.json').read_text(encoding='utf-8'))
    tauri_version = str(tauri_conf.get('version') or '').strip()
    if tauri_version != cargo_version:
        errors.append(
            f'tauri.conf.json version {tauri_version!r} does not match Cargo.toml {cargo_version!r}'
        )

    lock_version = parse_cargo_lock_version(root / 'Cargo.lock', pkg_name)
    if lock_version != cargo_version:
        errors.append(
            f'Cargo.lock version {lock_version!r} for {pkg_name!r} does not match Cargo.toml {cargo_version!r}'
        )

    tauri_id = str(tauri_conf.get('identifier') or '').strip()
    script_id = parse_package_macos_app_id(root / 'scripts' / 'package-macos.py')
    if tauri_id != script_id:
        errors.append(
            f'tauri.conf.json identifier {tauri_id!r} does not match scripts/package-macos.py APP_ID {script_id!r}'
        )

    tag = resolve_tag_name(env)
    if tag and tag != f'v{cargo_version}':
        errors.append(
            f'release tag {tag!r} must exactly equal {f"v{cargo_version}"!r}'
        )

    release_note = root / 'docs' / 'releases' / f'release-v{cargo_version}.md'
    if require_release_notes and (not cargo_version or not release_note.is_file()):
        errors.append(f'missing release note: docs/releases/release-v{cargo_version}.md')

    return {
        'ok': len(errors) == 0,
        'package': pkg_name,
        'version': cargo_version,
        'tag': tag,
        'release_note': str(release_note) if release_note.is_file() else '',
        'errors': errors,
    }


def main():
    parser = argparse.ArgumentParser(description='Verify ZyShot release version metadata.')
    parser.add_argument(
        '--require-release-notes',
        action='store_true',
        help='Require docs/releases/release-v<version>.md to exist.',
    )
    parser.add_argument(
        '--print-version',
        action='store_true',
        help='Print only the validated version string to stdout.',
    )
    args = parser.parse_args()

    result = verify_release_version(require_release_notes=args.require_release_notes)
    if not result['ok']:
        for err in result['errors']:
            print(f'Release version verification failed: {err}', file=sys.stderr)
        sys.exit(1)

    if args.print_version:
        print(result['version'])
        return

    tag_suffix = f" ({result['tag']})" if result['tag'] else ''
    print(f"Release version contract OK: v{result['version']}{tag_suffix}")


if __name__ == '__main__':
    main()
