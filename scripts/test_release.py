"""Run only against a published stable release in disposable user directories."""
from pathlib import Path
import hashlib
import os
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile


def run(*args, env=None):
    print('>', *args, flush=True)
    return subprocess.run(args, check=True, env=env, stdout=subprocess.PIPE, text=True).stdout


def download(url, path):
    run('curl.exe' if windows else 'curl', '-q', '-fsSL', '--retry', '3',
        '--proto', '=https', '--proto-redir', '=https', '-o', path, url)


def install(tag, path):
    path.mkdir()
    base = 'https://github.com/darkprince558/JEND/releases/download/' + tag + '/'
    download(base + 'checksums.txt', path / 'checksums.txt')
    download(base + asset, path / asset)
    digest = hashlib.sha256((path / asset).read_bytes()).hexdigest()
    rows = [r.split() for r in (path / 'checksums.txt').read_text().splitlines()]
    if [r for r in rows if r[-1] == asset] != [[digest, asset]]:
        raise ValueError('Invalid archive checksum')
    exe = path / binary
    if windows:
        with zipfile.ZipFile(path / asset) as archive:
            exe.write_bytes(archive.read(binary))
    else:
        with tarfile.open(path / asset) as archive:
            exe.write_bytes(archive.extractfile(binary).read())
        exe.chmod(0o755)
    version(exe, tag)
    return exe


def version(exe, tag):
    actual = run(exe, 'version', env=env).splitlines()
    if 'JEND ' + tag not in actual:
        raise ValueError(actual)


def check(exe):
    version(exe, current)
    if 'nearby' not in run(exe, 'nearby', '--help', env=env).lower():
        raise ValueError('Installed CLI does not expose Nearby')


def transfer(exe, mode='loopback'):
    if mode == 'loopback' and tuple(map(int, current[1:].split('.'))) < (2, 11, 0):
        return
    subprocess.run([sys.executable, 'scripts/test_connectivity.py', mode, exe],
                   check=True, env=env, timeout=150)


current = sys.argv[1]
if not re.fullmatch(r'v[0-9]+\.[0-9]+\.[0-9]+', current):
    raise ValueError('Expected stable version')
system = platform.system()
windows = system == 'Windows'
binary = 'jend.exe' if windows else 'jend'
cpu = {'x86_64': 'x86_64', 'amd64': 'x86_64', 'arm64': 'arm64', 'aarch64': 'arm64'}[platform.machine().lower()]
asset = f'jend_{system}_{cpu}.' + ('zip' if windows else 'tar.gz')
previous = 'v2.8.1'
with tempfile.TemporaryDirectory(prefix='JEND Trip 照片 ') as work:
    home = Path(work)
    env = dict(os.environ, HOME=work, USERPROFILE=work, JEND_INSTALL_DIR=str(home / '.local/bin'))
    marker = home / 'keep.txt'
    marker.write_text('preserved')
    fresh = install(current, home / 'fresh')
    check(fresh)
    transfer(fresh)
    if os.environ.get('JEND_VERIFY_LIVE') == '1':
        # Called once, on Linux, after publication and the package-manager update.
        transfer(fresh, 'live')
    reference = fresh.read_bytes()
    status = run(fresh, 'update', '--check', env=env)
    if 'Already up to date' not in status or fresh.read_bytes() != reference:
        raise ValueError(status)
    # Check the binary a user already has, including its own updater.
    # A new build with an older version label cannot establish that path.
    if tuple(map(int, current[1:].split('.'))) >= (2, 12, 0):
        installed = install('v2.11.0', home / 'installed')
        before = installed.read_bytes()
        available = run(installed, 'update', '--check', env=env)
        if 'Run jend update to install ' + current not in available or installed.read_bytes() != before:
            raise ValueError('Published upgrade check failed: ' + available)
        updated = run(installed, 'update', env=env)
        if 'Updated to ' + current not in updated or installed.read_bytes() != reference:
            raise ValueError('Published upgrade did not produce the released binary: ' + updated)
        check(installed)
        transfer(installed)
        print('Verified published v2.11.0 to', current, 'and transferred bytes', flush=True)
        installed.unlink()
    old = install(previous, home / 'upgrade')
    # Follow the documented standalone upgrade path for older unverified updaters.
    shutil.copy2(fresh, old)
    check(old)
    if old.read_bytes() != reference:
        raise ValueError('Manual upgrade differs from verified release')
    for exe in (fresh, old):
        exe.unlink()
        if exe.exists():
            raise ValueError('Removal failed')

    # Exercise the new updater in a running executable with an older version label.
    test = home / binary
    run('go', 'build', '-mod=readonly', '-ldflags=-X main.version=2.8.1', '-o', test, './cmd/jend')
    version(test, previous)
    result = run(test, 'update', env=env)
    if 'Updated to ' + current not in result:
        raise ValueError(result)
    version(test, current)
    if test.read_bytes() != reference:
        raise ValueError('Updated binary differs from verified release')
    transfer(test)
    test.unlink()
    if not windows:
        installer = Path('scripts/install.sh').read_text()
        script = home / 'previous.sh'
        script.write_text(installer.replace('releases/latest/download', 'releases/download/' + previous))
        exe = Path(env['JEND_INSTALL_DIR']) / binary
        run('sh', script, env=env)
        version(exe, previous)
        run('sh', 'scripts/install.sh', env=env)
        version(exe, current)
        if exe.read_bytes() != reference:
            raise ValueError('User installer differs from verified release')
        run('sh', 'scripts/install.sh', '--uninstall', env=env)
        if exe.exists() or (exe.parent / '.jend.install-sha256').exists():
            raise ValueError('User installer failed to remove its files')
    if marker.read_text() != 'preserved':
        raise ValueError('Unrelated file changed')
    print(system, cpu, previous, 'to', current, 'passed')
