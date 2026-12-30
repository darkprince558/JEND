"""Check the exact public JEND artifact set before publishing or after downloading."""
import hashlib
from pathlib import Path
import re
import sys
import tarfile
import zipfile


def verify(folder, tag):
    if not re.fullmatch(r'v[0-9]+\.[0-9]+\.[0-9]+', tag):
        raise ValueError('Expected a stable release tag')
    expected = {f'jend_{tag[1:]}_linux_{arch}.{fmt}'
                for arch in ('amd64', 'arm64') for fmt in ('apk', 'deb', 'rpm')}
    for arch in ('x86_64', 'arm64'):
        expected.update([f'jend_Windows_{arch}.zip', f'jend_Linux_{arch}.tar.gz',
                         f'jend_Darwin_{arch}.tar.gz'])
    for line in (folder / 'checksums.txt').read_text().splitlines():
        digest, name = line.split()
        if name not in expected:
            raise ValueError(f'Unexpected or duplicate artifact {name}')
        expected.remove(name)
        path = folder / name
        if path.is_symlink() or not 0 < path.stat().st_size <= 64 << 20:
            raise ValueError(f'Invalid artifact {name}')
        if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError(f'Checksum mismatch for {name}')
        if name.endswith('.zip'):
            with zipfile.ZipFile(path) as archive:
                if archive.namelist().count('jend.exe') != 1 or archive.testzip():
                    raise ValueError('Invalid Windows archive')
        if name.endswith('.tar.gz'):
            with tarfile.open(path) as archive:
                if archive.getnames().count('jend') != 1 or not archive.getmember('jend').isfile():
                    raise ValueError('Invalid Unix archive')
        if name.endswith(('.zip', '.tar.gz')) and (folder / 'homebrew').exists():
            manifest = folder / ('scoop/jend.json' if name.endswith('.zip') else 'homebrew/jend.rb')
            text = manifest.read_text()
            url = 'https://github.com/darkprince558/JEND/releases/download/' + tag + '/' + name
            if url not in text or digest not in text:
                raise ValueError(f'Package manifest does not match {name}')
    if expected:
        raise ValueError(f'Missing release files {sorted(expected)}')
    print(f'Checked 12 artifacts for {tag}')


if __name__ == '__main__':
    verify(Path(sys.argv[1]), sys.argv[2])
