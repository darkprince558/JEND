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
    before = exe.read_bytes()
    run(exe, 'nearby', '--help', env=env)
    for args in [('update', '--check'), ('update',)]:
        result = run(exe, *args, env=env)
        if 'Already up to date' not in result or before != exe.read_bytes():
            raise ValueError(result)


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
    reference = fresh.read_bytes()
    old = install(previous, home / 'upgrade')
    # Follow the documented standalone upgrade path for older unverified updaters.
    shutil.copy2(fresh, old)
    check(old)
    for exe in (fresh, old):
        exe.unlink()
        if exe.exists():
            raise ValueError('Removal failed')

    # Exercise the new updater in a running executable with an older version label.
    test = home / binary
    run('go', 'build', '-mod=readonly', '-ldflags=-X main.version=2.8.1', '-o', test, './cmd/jend')
    version(test, previous)
    original = test.read_bytes()
    status = run(test, 'update', '--check', env=env)
    if current not in status or test.read_bytes() != original:
        raise ValueError(status)
    result = run(test, 'update', env=env)
    if 'Updated to ' + current not in result:
        raise ValueError(result)
    version(test, current)
    if test.read_bytes() != reference:
        raise ValueError('Updated binary differs from verified release')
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
        run('sh', 'scripts/install.sh', '--uninstall', env=env)
        if exe.exists() or (exe.parent / '.jend.install-sha256').exists():
            raise ValueError('User installer failed to remove its files')
    if marker.read_text() != 'preserved':
        raise ValueError('Unrelated file changed')
    print(system, cpu, previous, 'to', current, 'passed')
