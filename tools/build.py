#!/usr/bin/env python3
"""Build and sign the Basal Android app without the native Android SDK tools (they don't run on ARM64).

Writes the binary manifest and a one-icon resource table directly, compiles with javac + D8, and
signs with a key kept outside the repo. Downloads (JDK, android.jar, d8, apksigner) are shared with
Field Calc: run ~/Projects/field-calc/tools/setup.py once.
"""
import hashlib, json, os, secrets, shutil, struct, subprocess, zipfile
from pathlib import Path

VERSION_CODE = 3
VERSION_NAME = '0.6.0'
PACKAGE = 'io.github.jimbosbagoftricks.basal'

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path(os.environ.get('FIELD_CALC_TOOLS', str(Path.home() / '.cache/field-calc-tools')))
JDK = next(CACHE.glob('jdk-*/bin'))
ANDROID = CACHE / 'platform/android-35/android.jar'
TOOLS = CACHE / 'build-tools/android-15/lib'
BUILD = ROOT / 'build'
WEB = ['index.html', 'styles.css', 'app.js', 'cycle.js', 'manifest.webmanifest']
URI = 'http://schemas.android.com/apk/res/android'
NONE = 0xffffffff
IDS = {'theme': 0x01010000, 'label': 0x01010001, 'icon': 0x01010002, 'name': 0x01010003, 'exported': 0x01010010,
       'launchMode': 0x0101001d, 'configChanges': 0x0101001f, 'minSdkVersion': 0x0101020c, 'versionCode': 0x0101021b,
       'versionName': 0x0101021c, 'targetSdkVersion': 0x01010270, 'allowBackup': 0x01010280, 'required': 0x0101028e,
       'foregroundServiceType': 0x01010599, 'usesPermissionFlags': 0x01010644}
ICON = 0x7f010000

def chunk(kind, header, payload=b''):
    return struct.pack('<HHI', kind, 8 + len(header), 8 + len(header) + len(payload)) + header + payload

def pool(strings):
    data, offsets = b'', []
    for s in strings:
        raw = s.encode(); assert len(raw) < 128 and s.isascii()
        offsets.append(len(data)); data += bytes([len(s), len(raw)]) + raw + b'\0'
    data += b'\0' * (-len(data) % 4)
    return chunk(1, struct.pack('<IIIII', len(strings), 0, 0x100, 28 + 4 * len(strings), 0), struct.pack(f'<{len(offsets)}I', *offsets) + data)

def manifest():
    strings = list(IDS)
    def ix(s):
        if s not in strings: strings.append(s)
        return strings.index(s)
    kinds = {str: 3, bool: 0x12, int: 0x10}
    node = struct.pack('<II', 1, NONE)
    def element(tag, attrs=(), *children):
        out = b''
        items = sorted(attrs.items() if attrs else [], key=lambda kv: IDS.get(kv[0], 0))
        for name, value in items:
            kind = kinds[type(value)]
            if name == 'icon': kind = 1  # reference
            data = ix(value) if kind == 3 else (NONE if value else 0) if kind == 0x12 else value
            out += struct.pack('<IIIHBBI', ix(URI) if name in IDS else NONE, ix(name), data if kind == 3 else NONE, 8, 0, kind, data)
        return (chunk(0x0102, node, struct.pack('<IIHHHHHH', NONE, ix(tag), 20, 20, len(items), 0, 0, 0) + out)
                + b''.join(children) + chunk(0x0103, node, struct.pack('<II', NONE, ix(tag))))
    p = 'android.permission.'
    def action(name): return element('action', {'name': name})
    permissions = [element('uses-permission', {'name': p + 'BLUETOOTH_SCAN', 'usesPermissionFlags': 0x10000})] + [
        element('uses-permission', {'name': p + n}) for n in ['BLUETOOTH_CONNECT', 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_CONNECTED_DEVICE',
            'POST_NOTIFICATIONS', 'RECEIVE_BOOT_COMPLETED', 'WAKE_LOCK', 'REQUEST_IGNORE_BATTERY_OPTIMIZATIONS', 'INTERNET', 'REQUEST_INSTALL_PACKAGES']]
    body = element('manifest', {'package': PACKAGE, 'versionCode': VERSION_CODE, 'versionName': VERSION_NAME},
        element('uses-sdk', {'minSdkVersion': 31, 'targetSdkVersion': 35}), *permissions,
        element('uses-feature', {'name': 'android.hardware.bluetooth_le', 'required': True}),
        element('application', {'label': 'Basal', 'icon': ICON, 'allowBackup': False},
            element('activity', {'name': PACKAGE + '.MainActivity', 'exported': True, 'launchMode': 1, 'configChanges': 0x04a0},
                element('intent-filter', None, action('android.intent.action.MAIN'), element('category', {'name': 'android.intent.category.LAUNCHER'}))),
            element('service', {'name': PACKAGE + '.ThermometerService', 'exported': False, 'foregroundServiceType': 0x10}),
            element('receiver', {'name': PACKAGE + '.BootReceiver', 'exported': True},
                element('intent-filter', None, action('android.intent.action.BOOT_COMPLETED'), action('android.intent.action.MY_PACKAGE_REPLACED'))),
            element('receiver', {'name': PACKAGE + '.Updater$InstallResult', 'exported': False})))
    body = chunk(0x0100, node, struct.pack('<II', ix('android'), ix(URI))) + body + chunk(0x0101, node, struct.pack('<II', ix('android'), ix(URI)))
    return chunk(3, b'', pool(strings) + chunk(0x0180, b'', struct.pack(f'<{len(IDS)}I', *IDS.values())) + body)

def resources():
    """resources.arsc with a single drawable, 0x7f010000 -> res/icon.png"""
    config = struct.pack('<I', 64) + b'\0' * 60
    spec = chunk(0x0202, struct.pack('<BBHI', 1, 0, 0, 1), struct.pack('<I', 0))
    entry = struct.pack('<HHI', 8, 0, 0) + struct.pack('<HBBI', 8, 0, 3, 0)
    header = struct.pack('<BBHII', 1, 0, 0, 1, 20 + 64 + 4) + config
    table = chunk(0x0201, header, struct.pack('<I', 0) + entry)
    types, keys = pool(['drawable']), pool(['icon'])
    name = PACKAGE.encode('utf-16le').ljust(256, b'\0')
    head = 288
    package = chunk(0x0200, struct.pack('<I', 0x7f) + name + struct.pack('<IIIII', head, 1, head + len(types), 1, 0), types + keys + spec + table)
    return chunk(2, struct.pack('<I', 1), pool(['res/icon.png']) + package)

def main():
    shutil.rmtree(BUILD, ignore_errors=True)
    for d in ('classes', 'dex'): (BUILD / d).mkdir(parents=True)
    run = lambda *a, **k: subprocess.run([str(x) for x in a], check=True, **k)
    run(JDK / 'javac', '--release', '11', '-Xlint:-options', '-nowarn', '-classpath', ANDROID, '-d', BUILD / 'classes', *sorted((ROOT / 'android/src').glob('*.java')))
    jar = BUILD / 'classes.jar'
    with zipfile.ZipFile(jar, 'w') as z:
        for f in sorted((BUILD / 'classes').rglob('*.class')): z.write(f, f.relative_to(BUILD / 'classes'))
    run(JDK / 'java', '-cp', TOOLS / 'd8.jar', 'com.android.tools.r8.D8', '--release', '--min-api', '31', '--lib', ANDROID, '--output', BUILD / 'dex', jar)
    unsigned = BUILD / 'unsigned.apk'
    with zipfile.ZipFile(unsigned, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('AndroidManifest.xml', manifest())
        z.writestr('resources.arsc', resources(), zipfile.ZIP_STORED)
        z.write(ROOT / 'assets/icons/icon-512.png', 'res/icon.png', zipfile.ZIP_STORED)
        z.write(BUILD / 'dex/classes.dex', 'classes.dex')
        for f in WEB: z.write(ROOT / f, 'assets/' + f)
        for f in sorted((ROOT / 'assets/icons').iterdir()): z.write(f, 'assets/assets/icons/' + f.name)
    identity = Path.home() / '.local/share/basal-signing'; identity.mkdir(exist_ok=True, mode=0o700)
    password, keystore = identity / 'password', identity / 'basal.jks'
    if not keystore.exists():  # first build only: every later update must be signed with this same key
        password.touch(mode=0o600); password.write_text(secrets.token_urlsafe(32))
    env = {**os.environ, 'BASAL_KEY_PASSWORD': password.read_text()}
    if not keystore.exists():
        run(JDK / 'keytool', '-genkeypair', '-keystore', keystore, '-storepass:env', 'BASAL_KEY_PASSWORD', '-keypass:env', 'BASAL_KEY_PASSWORD',
            '-alias', 'basal', '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000', '-dname', 'CN=Basal', '-noprompt', env=env)
        keystore.chmod(0o600)
    apk = BUILD / f'Basal-{VERSION_NAME}.apk'
    signer = [JDK / 'java', '-jar', TOOLS / 'apksigner.jar']
    run(*signer, 'sign', '--ks', keystore, '--ks-pass', 'env:BASAL_KEY_PASSWORD', '--min-sdk-version', '31', '--out', apk, unsigned, env=env)
    run(*signer, 'verify', '--min-sdk-version', '31', apk)
    with zipfile.ZipFile(apk) as z:
        info = z.getinfo('resources.arsc')
        with open(apk, 'rb') as f:
            f.seek(info.header_offset + 26); n, x = struct.unpack('<HH', f.read(4))
        assert info.compress_type == zipfile.ZIP_STORED and (info.header_offset + 30 + n + x) % 4 == 0, 'resources.arsc must be stored and aligned'
    print(json.dumps({'version': VERSION_NAME, 'versionCode': VERSION_CODE, 'apk': str(apk), 'sha256': hashlib.sha256(apk.read_bytes()).hexdigest(), 'bytes': apk.stat().st_size}, indent=2))

if __name__ == '__main__': main()
