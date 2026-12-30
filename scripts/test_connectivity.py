"""Exercise real CLI processes. Only 'live' uses JEND's public services."""

import argparse
from contextlib import contextmanager
from hashlib import sha256
import os
from pathlib import Path
import re
import socket
import subprocess
import tempfile
import time


class Failure(Exception):
    pass


def require(condition, message):
    if not condition:
        raise Failure(message)


def port(kind):
    with socket.socket(socket.AF_INET, kind) as sock:
        sock.bind(('127.0.0.1', 0))
        return str(sock.getsockname()[1])


class Peer:
    def __init__(self, exe, root, role, args, settings):
        self.path = root / role
        self.path.mkdir()
        self.log = root / (role + '.log')
        # Separate home and config per client. Do not inherit a working private
        # deployment that could mask a broken public default, or AWS credentials.
        env = {k: v for k, v in os.environ.items() if not k.upper().startswith(('JEND_', 'AWS_'))}
        for key in ('HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME'):
            env[key] = str(self.path)
        env.update(settings, AWS_EC2_METADATA_DISABLED='true')
        with self.log.open('wb') as output:
            self.child = subprocess.Popen(
                [str(exe), *args, '--headless', '--no-history', '--no-clipboard', '--timeout', '45s'],
                stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT, cwd=self.path, env=env)

    def text(self):
        return self.log.read_text(encoding='utf-8', errors='replace')

    def wait_for(self, marker):
        limit = time.monotonic() + 18
        while time.monotonic() < limit:
            log = self.text()
            if marker in log:
                return
            if self.child.poll() is not None or 'Still listening locally' in log:
                break
            time.sleep(.08)
        raise Failure('sender did not reach ' + marker)

    def finish(self, success):
        rc = self.child.wait(timeout=50)
        require((rc == 0) == success, f'{self.path.name} unexpected exit {rc}')

    def close(self):
        if self.child.poll() is None:
            self.child.kill()
        self.child.wait()


@contextmanager
def lab(exe):
    with tempfile.TemporaryDirectory(prefix='jend test ') as tmp:
        root = Path(tmp)
        peers = []

        def start(role, args, settings):
            peer = Peer(exe, root, role, args, settings)
            peers.append(peer)
            return peer

        try:
            yield root, start
        except (Failure, subprocess.TimeoutExpired) as err:
            for peer in peers:
                # Log only known states. Never expose the raw invite or server response.
                events = [s for s in ('Cognito', 'Online signaling ready', 'signaling unavailable',
                          'Still listening locally', 'ICE checks failed', 'working TURN service',
                          'ICE selected a TURN relay', 'Authenticated!', 'Integrity Check: PASSED',
                          'missing delivery receipt', 'Transfer complete!', 'deadline exceeded')
                          if s.lower() in peer.text().lower()]
                print(peer.path.name, peer.child.poll(), events, flush=True)
            if isinstance(err, subprocess.TimeoutExpired):
                raise Failure('CLI timed out') from None
            raise
        finally:
            for peer in peers:
                peer.close()


def check(exe, case):
    with lab(exe) as (root, start):
        data = os.urandom(65553)
        src = root / 'payload.bin'
        src.write_bytes(data)
        number = port(socket.SOCK_DGRAM)
        args = ['send', str(src), '--port', number]
        rxargs = ['--dir', 'saved']
        txenv, rxenv = {}, {}
        marker = 'Online signaling ready'
        offline = 'ws://127.0.0.1:' + port(socket.SOCK_STREAM) + '/ws'
        if case in ('loopback', 'folder', 'zip', 'fallback'):
            rxargs += ['--host', '127.0.0.1', '--port', number]
            if case == 'fallback':
                txenv['JEND_NATIVE_SIGNAL_URL'] = offline
                marker = 'Still listening locally'
            else:
                args.append('--loopback')
                marker = 'Code: '
            if case == 'folder':
                src = root / 'Notes'
                (src / 'nested').mkdir(parents=True)
                (src / 'nested' / 'data.bin').write_bytes(data)
                (src / 'empty').touch()
                args[1] = str(src)
                rxargs.append('--unzip')
            if case == 'zip':
                args.append('--zip')
                rxargs.append('--unzip')
        elif case == 'signal-down':
            tx = start('sender', args, dict(JEND_NATIVE_SIGNAL_URL=offline, JEND_RELAY_ONLY='true'))
            tx.finish(False)
            require('signaling unavailable' in tx.text() and 'Still listening locally' not in tx.text()
                    and 'Transfer complete!' not in tx.text(), 'signaling outage misreported')
            return
        elif case == 'turn-down':
            txenv = dict(JEND_NATIVE_SIGNAL_URL='ws://127.0.0.1:18748/api/ws',
                         JEND_TURN_AUTH_URL='http://127.0.0.1:' + port(socket.SOCK_STREAM) + '/turn-auth',
                         JEND_RELAY_ONLY='true')
            rxenv = txenv.copy()
        elif case == 'live':
            # Use stock sender settings. Forcing the receiver onto TURN prevents
            # mDNS or same-runner direct connectivity from hiding a cloud outage.
            rxenv['JEND_RELAY_ONLY'] = 'true'
        else:
            raise Failure('unknown test')
        tx = start('sender', args, txenv)
        tx.wait_for(marker)
        invite = re.search(r'(?m)^Code: ([A-Za-z0-9-]+)$', tx.text())
        require(invite, 'no usable native code')
        rx = start('receiver', ['receive', invite[1], *rxargs], rxenv)
        ok = case != 'turn-down'
        rx.finish(ok)
        tx.finish(ok)
        out = rx.path / 'saved'
        if not ok:
            for peer in (rx, tx):
                require('working TURN service' in peer.text() and 'Transfer complete!' not in peer.text(),
                        'relay failure did not identify TURN')
            require(not any(out.rglob('*')), 'unexpected delivery after failed relay')
            return
        require('Transfer complete!' in tx.text() and 'Integrity Check: PASSED' in rx.text(),
                'missing delivery or integrity confirmation')
        if case == 'live':
            for peer in (tx, rx):
                log = peer.text()
                require('Authenticated!' in log and 'ICE selected a TURN relay' in log
                        and 'Still listening locally' not in log and 'Cognito' not in log,
                        'expected authenticated, relayed traffic on both peers')
        target = out / 'payload.bin'
        if case == 'folder':
            target = out / 'Notes/nested/data.bin'
            require((out / 'Notes/empty').read_bytes() == b'', 'lost empty folder entry')
        require(sha256(target.read_bytes()).digest() == sha256(data).digest(), 'payload changed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['live', 'loopback', 'offline', 'archives'])
    parser.add_argument('executable', type=Path)
    options = parser.parse_args()
    cases = {'offline': ['signal-down', 'fallback', 'turn-down'], 'archives': ['folder', 'zip']}
    for name in cases.get(options.mode, [options.mode]):
        try:
            check(options.executable.resolve(strict=True), name)
        except Failure as exc:
            raise SystemExit(f'FAIL {name}: {exc}') from None
        print('PASS', name, flush=True)
