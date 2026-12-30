#!/usr/bin/env python3
"""生成 macOS (arm64 / x64) 安装包。运行 python3 scripts/package-macos.py [--arch arm64|x64]。
签名指纹固定在当前用户的应用支持目录。缺少原证书时停止，禁止回退临时签名。
"""
import argparse
import json
import os
from pathlib import Path
import platform
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent.parent
APP_ID = 'io.github.wbzhangyuan.zyshot'
CERT = os.environ.get('ZYSHOT_SIGN_CERT', 'ZyShot Local Signing')
PIN = Path.home() / 'Library/Application Support' / APP_ID / 'signing.sha1'


def run(*args):
    subprocess.run(args, check=True, cwd=ROOT)


def text(*args):
    return subprocess.check_output(args, cwd=ROOT, stderr=subprocess.STDOUT, text=True)


def build_artifacts(package_id, binary, rust_target=None):
    cmd = ['cargo', 'build', '--release', '--offline', '--locked',
           '--message-format=json-render-diagnostics']
    if rust_target:
        cmd.extend(['--target', rust_target])
    output = subprocess.check_output(
        cmd, cwd=ROOT, text=True, env={**os.environ, 'ZYSHOT_BUNDLE_MACOS': '1'},
    )
    executable = helper_dir = None
    for line in output.splitlines():
        if not line.startswith('{'):
            continue
        event = json.loads(line)
        if event.get('package_id') != package_id:
            continue
        if event['reason'] == 'build-script-executed':
            helper_dir = Path(event['out_dir'])
        elif event['reason'] == 'compiler-artifact' and event.get('executable'):
            if event['target']['name'] == binary:
                executable = Path(event['executable'])
    if executable is None or helper_dir is None:
        raise SystemExit('Cargo did not report the application and its helper build directory.')
    return executable, helper_dir


def identity(adhoc=False, developer_id=False, keychain=None):
    if adhoc:
        return None
    find_cmd = ['security', 'find-identity', '-v', '-p', 'codesigning']
    if keychain:
        find_cmd.append(str(keychain))
    identities = text(*find_cmd)
    if developer_id:
        env_id = os.environ.get('ZYSHOT_SIGN_IDENTITY', '').strip()
        if env_id:
            if re.fullmatch('[A-Fa-f0-9]{40}', env_id):
                pin = env_id.upper()
                if f'{pin} "Developer ID Application:' not in identities:
                    raise SystemExit('指定的 Developer ID 签名指纹在钥匙串中不可用')
                return pin
            if f'"{env_id}"' not in identities:
                raise SystemExit(f'指定的 Developer ID 证书在钥匙串中不可用: {env_id}')
            return env_id
        matches = re.findall(r'([A-F0-9]{40}) "(Developer ID Application: [^"]+)"', identities)
        if len(matches) != 1:
            raise SystemExit(
                f'钥匙串中预期找到 1 张 Developer ID Application 证书，实际找到 {len(matches)} 张'
            )
        return matches[0][0]
    env_pin = os.environ.get('ZYSHOT_SIGN_IDENTITY', '').strip().upper()
    pin = env_pin or (PIN.read_text().strip().upper() if PIN.exists() else '')
    if not re.fullmatch('[A-F0-9]{40}', pin) or f'{pin} "{CERT}"' not in identities:
        raise SystemExit(
            '签名不可用，请检查登录钥匙串和 '
            + str(PIN)
            + '，或传入 --adhoc 进行临时签名测试'
        )
    return pin


ARCH_SPECS = {
    'arm64': ('aarch64-apple-darwin', 'arm64'),
    'x64': ('x86_64-apple-darwin', 'x86_64'),
}


def parse_args(argv):
    parser = argparse.ArgumentParser(description='Build and package ZyShot macOS (arm64/x64) DMG.')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--adhoc', action='store_true', help='Use ad-hoc signature (-).')
    mode.add_argument(
        '--developer-id',
        action='store_true',
        help='Sign with Apple Developer ID Application (hardened runtime + timestamp).',
    )
    parser.add_argument(
        '--arch',
        choices=sorted(ARCH_SPECS.keys()),
        default='arm64',
        help='Target macOS architecture (default: arm64).',
    )
    parser.add_argument('--keychain', help='Explicit keychain path for Developer ID lookup/signing.')
    parser.add_argument('--output', help='Copy the resulting DMG to this output path.')
    return parser.parse_args(argv)


def main():
    if platform.system() != 'Darwin':
        raise SystemExit('仅支持在 macOS 上构建 DMG')
    args = parse_args(sys.argv[1:])
    arch = args.arch
    rust_target, lipo_arch = ARCH_SPECS[arch]
    host_lipo_arch = 'arm64' if platform.machine() == 'arm64' else 'x86_64'
    use_explicit_target = (lipo_arch != host_lipo_arch)
    adhoc = args.adhoc
    developer_id = args.developer_id
    keychain = args.keychain
    pin = identity(adhoc=adhoc, developer_id=developer_id, keychain=keychain)
    sign_id = '-' if adhoc else pin
    config = json.loads((ROOT / 'tauri.conf.json').read_text())
    name, version = config['productName'], config['version']
    meta = json.loads(text('cargo', 'metadata', '--offline', '--locked',
                           '--no-deps', '--format-version', '1'))
    package, = meta['packages']
    binary = package['name']
    if config['identifier'] != APP_ID or package['version'] != version:
        raise SystemExit('应用标识或版本与打包配置不一致')
    runtime = Path(subprocess.check_output(
        [sys.executable, str(ROOT / 'scripts/build-ocr-fallback.py'), '--arch', lipo_arch],
        text=True, cwd=ROOT,
    ).strip())
    executable, helper_dir = build_artifacts(
        package['id'], binary, rust_target if use_explicit_target else None,
    )
    target = Path(meta['target_directory'])
    run('lipo', executable, '-verify_arch', lipo_arch)
    for binary_name in ('zyshot-translate', 'zyshot-ocr'):
        run('lipo', helper_dir / binary_name, '-verify_arch', lipo_arch)
    # 独立构建目录，保留旧包供升级验证，避免旧资源混入。
    stage = Path(tempfile.mkdtemp(prefix=f'macos-{arch}-{version}-', dir=target))
    volume = stage / 'volume'
    app = volume / (name + '.app')
    contents = app / 'Contents'
    (contents / 'MacOS').mkdir(parents=True)
    (contents / 'Resources').mkdir()
    keychain_args = ['--keychain', keychain] if keychain else []
    if developer_id:
        sign_exec_args = ['--force', '--options', 'runtime', '--timestamp', *keychain_args]
        sign_dmg_args = ['--force', '--timestamp', *keychain_args]
    else:
        sign_exec_args = ['--timestamp=none']
        sign_dmg_args = ['--timestamp=none']
    for helper_name in ('zyshot-translate', 'zyshot-ocr', 'zyshot-ocr-fallback'):
        helper = contents / 'MacOS' / helper_name
        source = runtime / 'bin/tesseract' if helper_name == 'zyshot-ocr-fallback' else helper_dir / helper_name
        shutil.copy(source, helper)
        run('codesign', '--sign', sign_id, *sign_exec_args, helper)
        run('codesign', '--verify', '--strict', helper)
    resources = contents / 'Resources' / 'ocr-fallback'
    tessdata = resources / 'tessdata'
    (tessdata / 'configs').mkdir(parents=True)
    for asset in ('eng.traineddata', 'chi_sim.traineddata', 'configs/tsv'):
        shutil.copyfile(runtime / 'share/tessdata' / asset, tessdata / asset)
    shutil.copyfile(runtime.parent / 'tesseract-5.5.1/LICENSE', resources / 'Tesseract-and-tessdata-LICENSE.txt')
    shutil.copyfile(runtime.parent / 'leptonica-1.85.0/leptonica-license.txt', resources / 'Leptonica-LICENSE.txt')
    shutil.copy(executable, contents / 'MacOS' / binary)
    shutil.copy(ROOT / 'icons/icon.icns', contents / 'Resources/icon.icns')
    info = dict(CFBundleIdentifier=APP_ID, CFBundleName=name, CFBundleDisplayName=name,
                CFBundleExecutable=binary, CFBundleIconFile='icon.icns',
                CFBundleShortVersionString=version, CFBundleVersion=version,
                CFBundlePackageType='APPL', CFBundleInfoDictionaryVersion='6.0',
                NSHighResolutionCapable=True,
                LSMinimumSystemVersion=config['bundle']['macOS']['minimumSystemVersion'])
    (contents / 'Info.plist').write_bytes(plistlib.dumps(info))
    run('codesign', '--sign', sign_id, *sign_exec_args, app)
    if adhoc or developer_id:
        run('codesign', '--verify', '--deep', '--strict', app)
    else:
        requirement = f'identifier "{APP_ID}" and certificate leaf = H"{pin.lower()}"'
        run('codesign', '--verify', '--deep', '--strict', '-R=' + requirement, app)
        if 'designated => ' + requirement not in text('codesign', '-d', '-r-', app).splitlines():
            raise SystemExit('签名要求变动，请先验证升级兼容性')
    (volume / 'Applications').symlink_to('/Applications')
    dmg = stage / f'{name}-{version}-macOS-{arch}.dmg'
    run('hdiutil', 'create', '-volname', name, '-format', 'UDZO', '-fs', 'HFS+',
        '-srcfolder', volume, dmg)
    run('codesign', '--sign', sign_id, *sign_dmg_args, dmg)
    run('codesign', '--verify', '--strict', dmg)
    run('hdiutil', 'verify', dmg)
    if args.output:
        out_path = Path(args.output)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(dmg, out_path)
        print(out_path)
    else:
        print(dmg)


if __name__ == '__main__':
    main()
