#!/usr/bin/env python3
"""生成本机 Apple Silicon 安装包。运行 python3 scripts/package-macos.py。
签名指纹固定在当前用户的应用支持目录。缺少原证书时停止，禁止回退临时签名。
"""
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


def identity(adhoc=False):
    if adhoc:
        return None
    env_pin = os.environ.get('ZYSHOT_SIGN_IDENTITY', '').strip().upper()
    pin = env_pin or (PIN.read_text().strip().upper() if PIN.exists() else '')
    identities = text('security', 'find-identity', '-v', '-p', 'codesigning')
    if not re.fullmatch('[A-F0-9]{40}', pin) or f'{pin} "{CERT}"' not in identities:
        raise SystemExit(
            '签名不可用，请检查登录钥匙串和 '
            + str(PIN)
            + '，或传入 --adhoc 进行临时签名测试'
        )
    return pin


def main():
    if platform.system() != 'Darwin' or platform.machine() != 'arm64':
        raise SystemExit('仅支持 Apple Silicon Mac')
    adhoc = '--adhoc' in sys.argv[1:]
    pin = identity(adhoc=adhoc)
    sign_id = '-' if adhoc else pin
    config = json.loads((ROOT / 'tauri.conf.json').read_text())
    name, version = config['productName'], config['version']
    meta = json.loads(text('cargo', 'metadata', '--offline', '--locked',
                           '--no-deps', '--format-version', '1'))
    package, = meta['packages']
    binary = package['name']
    if config['identifier'] != APP_ID or package['version'] != version:
        raise SystemExit('应用标识或版本与打包配置不一致')
    run('cargo', 'build', '--release', '--offline', '--locked')
    target = Path(meta['target_directory'])
    release = target / 'release'
    run('lipo', '-verify_arch', 'arm64', release / binary)
    # 独立构建目录，保留旧包供升级验证，避免旧资源混入。
    stage = Path(tempfile.mkdtemp(prefix=f'macos-{version}-', dir=target))
    volume = stage / 'volume'
    app = volume / (name + '.app')
    contents = app / 'Contents'
    (contents / 'MacOS').mkdir(parents=True)
    (contents / 'Resources').mkdir()
    helper = contents / 'MacOS' / 'zyshot-translate'
    shutil.copy(release / helper.name, helper)
    run('codesign', '--sign', sign_id, '--timestamp=none', helper)
    run('codesign', '--verify', '--strict', helper)
    shutil.copy(release / binary, contents / 'MacOS' / binary)
    shutil.copy(ROOT / 'icons/icon.icns', contents / 'Resources/icon.icns')
    info = dict(CFBundleIdentifier=APP_ID, CFBundleName=name, CFBundleDisplayName=name,
                CFBundleExecutable=binary, CFBundleIconFile='icon.icns',
                CFBundleShortVersionString=version, CFBundleVersion=version,
                CFBundlePackageType='APPL', CFBundleInfoDictionaryVersion='6.0',
                NSHighResolutionCapable=True,
                LSMinimumSystemVersion=config['bundle']['macOS']['minimumSystemVersion'])
    (contents / 'Info.plist').write_bytes(plistlib.dumps(info))
    run('codesign', '--sign', sign_id, '--timestamp=none', app)
    if adhoc:
        run('codesign', '--verify', '--deep', '--strict', app)
    else:
        requirement = f'identifier "{APP_ID}" and certificate leaf = H"{pin.lower()}"'
        run('codesign', '--verify', '--deep', '--strict', '-R=' + requirement, app)
        if 'designated => ' + requirement not in text('codesign', '-d', '-r-', app).splitlines():
            raise SystemExit('签名要求变动，请先验证升级兼容性')
    (volume / 'Applications').symlink_to('/Applications')
    dmg = stage / f'{name}-{version}-macOS-arm64.dmg'
    run('hdiutil', 'create', '-volname', name, '-format', 'UDZO', '-fs', 'HFS+',
        '-srcfolder', volume, dmg)
    run('codesign', '--sign', sign_id, '--timestamp=none', dmg)
    run('codesign', '--verify', '--strict', dmg)
    run('hdiutil', 'verify', dmg)
    print(dmg)


if __name__ == '__main__':
    main()
