#!/usr/bin/env python3
"""Owner-only release transaction. The CLI is fixed to the production root.

Run from the immutable candidate release as root during exclusive maintenance.
No shell callback, backup policy, account restore, or session restore is provided.
"""
from __future__ import annotations

import argparse
import contextlib
import datetime as dt
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import select
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid

ROOT = Path('/var/www/learnharness')
OWNER = 'learnharness-runtime@owner.service'
GATEWAY = 'learnharness-gateway.service'
UNITS = ('learnharness-runtime@.service', 'learnharness-gateway.service', 'learnharness-network-guard.service')
PRESERVED = {'users', 'user-hosts', 'private', 'backups', '__pycache__'}
RELEASE = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,119}\Z')


class ReleaseError(Exception):
    """Messages never include captured subprocess output or profile contents."""


class ReleaseInterrupted(ReleaseError):
    pass


class UnsafeActivationGroup(ReleaseError):
    """No profile replacement is allowed while a child might still write."""


@contextlib.contextmanager
def postponed_termination():
    signals = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)
    previous = {number: signal.getsignal(number) for number in signals}
    pending = []
    for number, handler in previous.items():
        if handler != signal.SIG_IGN:
            signal.signal(number, lambda number, _frame: pending.append(number))
    try:
        yield
    finally:
        for number, handler in previous.items():
            signal.signal(number, handler)
    if pending:
        raise ReleaseInterrupted('The bounded activation completed after an interruption request.')


@contextlib.contextmanager
def protected_recovery():
    previous = {number: signal.getsignal(number) for number in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)}
    for number in previous:
        signal.signal(number, signal.SIG_IGN)
    try:
        yield
    finally:
        for number, handler in previous.items():
            signal.signal(number, handler)


def require(condition, message):
    if not condition:
        raise ReleaseError(message)


def valid_release(value):
    require(isinstance(value, str) and RELEASE.fullmatch(value) is not None, 'Invalid release name.')
    return value


def private_json(path, value):
    fd, name = tempfile.mkstemp(prefix='.' + path.name + '-', dir=path.parent)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, 'w') as stream:
            json.dump(value, stream, sort_keys=True, separators=(',', ':'))
            stream.write('\n')
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(name, path)
        sync_directory(path.parent)
    finally:
        with contextlib.suppress(FileNotFoundError):
            os.unlink(name)


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def no_links(path):
    require(path.is_absolute() and '..' not in path.parts, 'Administrative paths must be absolute and normalized.')
    for item in reversed((path, *path.parents)):
        if item.exists() or item.is_symlink():
            require(not item.is_symlink(), 'Administrative paths must not contain symbolic links.')


def metadata(path):
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode), 'Only regular files and directories may enter a release point.')
    require(not stat.S_ISREG(info.st_mode) or info.st_nlink == 1, 'Hard-linked files are refused in release points.')
    result = {'type': 'directory' if stat.S_ISDIR(info.st_mode) else 'file',
              'mode': stat.S_IMODE(info.st_mode), 'uid': info.st_uid, 'gid': info.st_gid,
              'mtimeNs': info.st_mtime_ns}
    if result['type'] == 'file':
        result['size'] = info.st_size
        digest = hashlib.sha256()
        with path.open('rb') as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b''):
                digest.update(block)
        after = path.lstat()
        require((info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns) ==
                (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns),
                'A release-point source changed during inspection.')
        result['sha256'] = digest.hexdigest()
    return result


def tree_manifest(source, *, skip=frozenset()):
    no_links(source)
    require(source.is_dir(), 'A required source directory is missing.')
    entries = {'.': metadata(source)}
    def walk(directory):
        for path in sorted(directory.iterdir()):
            relative = path.relative_to(source)
            if any(part in skip for part in relative.parts):
                continue
            item = metadata(path)
            entries[relative.as_posix()] = item
            if item['type'] == 'directory':
                walk(path)
    walk(source)
    return entries


def apply_metadata(path, entry):
    info = path.lstat()
    if (info.st_uid, info.st_gid) != (entry['uid'], entry['gid']):
        os.chown(path, entry['uid'], entry['gid'], follow_symlinks=False)
    os.chmod(path, entry['mode'], follow_symlinks=False)
    os.utime(path, ns=(entry['mtimeNs'], entry['mtimeNs']), follow_symlinks=False)


def atomic_copy(source, target, entry, *, owner=None):
    require(source.is_file() and not source.is_symlink(), 'A release source is not a regular file.')
    no_links(target.parent)
    if target.exists() or target.is_symlink():
        require(stat.S_ISREG(target.lstat().st_mode) and target.lstat().st_nlink == 1,
                'A deployment file is not regular and unlinked.')
    fd, temporary = tempfile.mkstemp(prefix='.release-copy-', dir=target.parent)
    temporary = Path(temporary)
    try:
        with source.open('rb') as incoming, os.fdopen(fd, 'wb') as outgoing:
            shutil.copyfileobj(incoming, outgoing, 1024 * 1024)
            outgoing.flush()
            os.fsync(outgoing.fileno())
        desired = dict(entry)
        if owner is not None:
            desired['uid'], desired['gid'] = owner
        apply_metadata(temporary, desired)
        require(metadata(temporary) == desired, 'A release-point copy failed its hash or metadata check.')
        os.replace(temporary, target)
        sync_directory(target.parent)
    finally:
        with contextlib.suppress(FileNotFoundError):
            temporary.unlink()


def copy_tree(source, target, entries):
    require(not target.exists() and not target.is_symlink(), 'Release-point copies require a new destination.')
    target.mkdir(mode=0o700)
    for name, entry in entries.items():
        if name == '.':
            continue
        destination = target / name
        if entry['type'] == 'directory':
            destination.mkdir(mode=0o700)
        else:
            atomic_copy(source / name, destination, entry)
    for name, entry in reversed(list(entries.items())):
        if entry['type'] == 'directory':
            apply_metadata(target if name == '.' else target / name, entry)
    require(tree_manifest(target) == entries, 'A coherent copy failed its complete manifest check.')


class FileLock:
    def __init__(self, path, *, owner=None):
        no_links(path)
        self.fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        try:
            require(stat.S_ISREG(os.fstat(self.fd).st_mode), 'An administration lock is not regular.')
            if owner is not None and (os.fstat(self.fd).st_uid, os.fstat(self.fd).st_gid) != owner:
                os.fchown(self.fd, *owner)
            fcntl.flock(self.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BaseException:
            os.close(self.fd)
            self.fd = None
            raise ReleaseError('Another deployment operation holds an administrative lock.') from None
    def close(self):
        if self.fd is not None:
            os.close(self.fd)
            self.fd = None
    def __enter__(self):
        return self
    def __exit__(self, *_):
        self.close()


class UsersLock:
    """The same O_EXCL/inode contract as gateway/accounts.mjs."""
    def __init__(self, root):
        self.path = root / 'accounts/users.json.lock'
        no_links(self.path.parent)
        try:
            self.fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            raise ReleaseError('The users registry is already locked; no stale lock is removed automatically.') from None
        self.identity = os.fstat(self.fd)
        self.retain = False
    def close(self):
        if self.fd is None:
            return
        os.close(self.fd)
        self.fd = None
        current = self.path.lstat()
        require((current.st_dev, current.st_ino) == (self.identity.st_dev, self.identity.st_ino)
                and stat.S_ISREG(current.st_mode), 'The users registry lock identity changed.')
        if not self.retain:
            self.path.unlink()
    def __enter__(self):
        return self
    def __exit__(self, *_):
        self.close()


def owner_registry(root):
    file = root / 'accounts/users.json'
    no_links(file)
    info = file.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= 4 * 1024 * 1024
            and not info.st_mode & 0o077, 'The private users registry is not valid for this operation.')
    document = json.loads(file.read_text())
    require(isinstance(document, dict) and document.get('version') == 1 and isinstance(document.get('users'), list),
            'The users registry has an unsupported structure.')
    ids, ports, enabled = set(), set(), []
    for user in document['users']:
        require(isinstance(user, dict) and type(user.get('enabled')) is bool,
                'The users registry has an invalid account.')
        identity, port = user.get('id'), user.get('upstreamPort')
        require(isinstance(identity, str) and identity not in ids and type(port) is int and port not in ports,
                'The users registry contains ambiguous accounts.')
        ids.add(identity)
        ports.add(port)
        if user['enabled']:
            enabled.append((identity, port))
    require(enabled == [('owner', 4109)], 'This transaction requires exactly the enabled owner account.')


class SystemController:
    """Fixed commands only; no caller-provided command or shell is accepted."""
    def __init__(self, root, *, runner=subprocess.run, actor_record=None):
        self.root = root
        self.runner = runner
        account = pwd.getpwnam('mmr') if actor_record is None else actor_record
        require(account.pw_uid == 1000, 'The deployment administrator must be mmr with UID 1000.')
        self.actor = account.pw_name
    def run(self, args, *, timeout=240):
        try:
            result = self.runner(args, cwd=self.root, stdin=subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=timeout)
        except (OSError, subprocess.TimeoutExpired):
            raise ReleaseError('An administrative release command failed or timed out.') from None
        require(result.returncode == 0, 'An administrative release command failed.')
        return result.stdout
    def gateway_release(self):
        item = json.loads(self.run(['docker', 'inspect', 'learnharness-account-gateway']))[0]
        labels = item['Config'].get('Labels') or {}
        gateway = valid_release(labels.get('learnharness.release'))
        require(labels.get('learnharness.gateway') == 'accounts'
                and item['Config']['Image'] == f'learnharness-gateway:{gateway}',
                'The active gateway release does not match its owned image reference.')
        return gateway
    def images(self, release, gateway_release=None):
        result = {}
        for kind, prefix in (('app', 'learnharness-personal'), ('gateway', 'learnharness-gateway')):
            tag = valid_release(gateway_release) if kind == 'gateway' and gateway_release is not None else release
            image = json.loads(self.run(['docker', 'image', 'inspect', f'{prefix}:{tag}']))[0]
            require(re.fullmatch(r'sha256:[a-f0-9]{64}', image['Id']) is not None, 'An image identity is invalid.')
            result[kind] = image['Id']
        return result
    def inventory(self, release, gateway_release=None):
        names = self.run(['docker', 'ps', '--filter', 'name=learnharness-user-', '--format', '{{.Names}}']).decode().split()
        require(names == ['learnharness-user-owner'], 'Another runtime is active, or the owner runtime is unavailable.')
        items = json.loads(self.run(['docker', 'inspect', 'learnharness-user-owner', 'learnharness-account-gateway']))
        require(len(items) == 2, 'The owner gateway/runtime inventory is incomplete.')
        gateway_args = {} if gateway_release is None else {'gateway_release': gateway_release}
        image_ids = self.images(release, **gateway_args)
        expected = {'/learnharness-user-owner': ('learnharness.user', 'owner', 'learnharness-personal'),
                    '/learnharness-account-gateway': ('learnharness.gateway', 'accounts', 'learnharness-gateway')}
        for item in items:
            key, label, image = expected.pop(item['Name'])
            tag = gateway_release if label == 'accounts' and gateway_release is not None else release
            require((item['Config'].get('Labels') or {}).get(key) == label
                    and item['Config']['Image'] == f'{image}:{tag}'
                    and item['Image'] == image_ids['app' if label == 'owner' else 'gateway']
                    and item['HostConfig']['RestartPolicy']['Name'] == 'no'
                    and item['State']['Running'] is True
                    and item['State'].get('Health', {}).get('Status') == 'healthy',
                    'An owner service does not match the active, healthy deployment.')
            if label == 'accounts' and gateway_release is not None:
                require((item['Config'].get('Labels') or {}).get('learnharness.release') == gateway_release,
                        'The independent gateway release label does not match its image reference.')
            mounts = {mount['Destination']: (mount['Source'], mount['RW'], mount['Type']) for mount in item['Mounts']}
            require(len(mounts) == len(item['Mounts']), 'An owner service has ambiguous mounts.')
            if label == 'owner':
                allowed = {'/profile': (str(self.root / 'profile'), True, 'bind'),
                           '/account-status': (str(self.root / 'gateway-state/account-status/owner'), False, 'bind')}
                require(mounts.get('/profile') == allowed['/profile']
                        and all(name in allowed and value == allowed[name] for name, value in mounts.items()),
                        'The owner runtime has an unexpected profile or authority mount.')
            else:
                require(mounts == {'/accounts': (str(self.root / 'accounts'), False, 'bind'),
                                   '/state': (str(self.root / 'gateway-state'), True, 'bind')},
                        'The account gateway has unexpected private mounts.')
        for unit in (OWNER, GATEWAY):
            require(self.run(['systemctl', 'is-active', unit]).decode().strip() == 'active'
                    and self.run(['systemctl', 'is-enabled', unit]).decode().strip() == 'enabled',
                    'Owner services must be active and enabled before the release.')
    def stop(self):
        self.run(['systemctl', 'stop', GATEWAY, OWNER])
        items = json.loads(self.run(['docker', 'inspect', 'learnharness-user-owner', 'learnharness-account-gateway']))
        require(all(item['State']['Running'] is False for item in items), 'An owner writer remained active after the pause.')
    def start_previous(self):
        self.run(['systemctl', 'start', OWNER, GATEWAY])
    def daemon_reload(self):
        self.run(['systemctl', 'daemon-reload'])
    def activate(self, release, script, gateway_release=None):
        # A transient cgroup contains every administrative descendant. Stop and
        # await it before allowing profile restoration, even if its client fails.
        unit = 'learnharness-upgrade-' + uuid.uuid4().hex + '.service'
        command = ['systemd-run', '--quiet', '--wait', '--collect', '--pipe', '--unit=' + unit,
                   '--property=User=' + self.actor, '--property=Group=' + self.actor,
                   '--property=Type=exec', '--property=KillMode=control-group',
                   '--property=Restart=no', '--property=RuntimeMaxSec=240s',
                   '--property=TimeoutStopSec=20s', '--property=MemoryMax=512M',
                   '--property=WorkingDirectory=' + str(self.root),
                   '--', '/bin/sh', str(script), release, '--defer-rollback']
        if gateway_release is not None:
            command.extend(['--gateway-release', valid_release(gateway_release)])
        result = None
        try:
            # SIGINT/TERM/HUP are recorded while the bounded command completes.
            # There is never a detached activate process racing restoration.
            with postponed_termination():
                result = self.runner(command, cwd=self.root, stdin=subprocess.DEVNULL,
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=270)
        finally:
            try:
                with protected_recovery():
                    self.stop_activation_group(unit)
            except BaseException:
                raise UnsafeActivationGroup('The administrative activation cgroup could not be proved stopped.') from None
        require(result is not None and result.returncode == 0, 'The candidate activation command failed.')
    def stop_activation_group(self, unit):
        require(re.fullmatch(r'learnharness-upgrade-[a-f0-9]{32}\.service', unit) is not None,
                'Invalid transient release unit identity.')
        # A collected unit can already be absent. A loaded unit must finish stop.
        self.runner(['systemctl', 'stop', unit], cwd=self.root, stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=35)
        result = self.runner(['systemctl', 'show', '-p', 'LoadState', '-p', 'ActiveState', '-p', 'ControlGroup', unit],
                             cwd=self.root, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, timeout=15)
        values = dict(line.split('=', 1) for line in result.stdout.decode().splitlines() if '=' in line)
        require(values.get('LoadState') in ('loaded', 'not-found')
                and values.get('ActiveState') in ('inactive', 'failed'),
                'The administrative activation cgroup has not stopped.')
        group = values.get('ControlGroup', '')
        if group:
            require(group.startswith('/') and '..' not in Path(group).parts and unit in Path(group).parts,
                    'The activation cgroup path is unexpected.')
            events = Path('/sys/fs/cgroup') / group.lstrip('/') / 'cgroup.events'
            if events.exists():
                values = dict(line.split() for line in events.read_text().splitlines())
                require(values.get('populated') == '0', 'The activation cgroup still contains a writer.')
    def verify(self, release, candidate, expected_images, gateway_release=None):
        gateway_args = {} if gateway_release is None else {'gateway_release': gateway_release}
        require(self.images(release, **gateway_args) == expected_images, 'Release image identities changed during activation.')
        self.inventory(release, **gateway_args)
        for route in ('/api/settings', '/api/chats', '/api/plugins'):
            with urllib.request.urlopen('http://127.0.0.1:4109' + route, timeout=20) as response:
                require(response.status == 200, 'The local owner API did not become healthy.')
                json.load(response)
        request = urllib.request.Request('http://127.0.0.1:4109/study', headers={
            'Host': 'owner.learning.mimtech.fr', 'X-Forwarded-Host': 'owner.learning.mimtech.fr',
            'X-Forwarded-Proto': 'https', 'X-Lh-Account-Gateway': '1',
            'X-Lh-Account-Id': 'owner', 'X-Lh-Account-Name': 'mmr',
        })
        with urllib.request.urlopen(request, timeout=20) as response:
            require(response.status == 200 and response.headers.get_content_type() == 'text/html',
                    'The account-aware study page did not render successfully.')
            response.read(2 * 1024 * 1024)
        # Anonymous edge checks only. Authenticated external checks precede stdin commit.
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *_):
                return None
        opener = urllib.request.build_opener(NoRedirect())
        for route, expected in (('/', 303), ('/api/chats', 401)):
            try:
                response = opener.open('https://owner.learning.mimtech.fr' + route, timeout=20)
                status = response.status
                response.close()
            except urllib.error.HTTPError as error:
                status = error.code
                error.close()
            require(status == expected, 'An anonymous HTTPS boundary check failed.')
        with opener.open('https://owner.learning.mimtech.fr/learning-sw.js', timeout=20) as response:
            require(response.status == 200 and response.headers.get_content_type() == 'application/javascript'
                    and response.headers.get('Cache-Control', '').strip().lower() == 'no-cache',
                    'The trusted worker HTTPS check failed.')
            require(response.read(256 * 1024 + 1) == (candidate / 'public/learning-sw.js').read_bytes(),
                    'The trusted worker does not match the candidate source.')


def read_verdict(timeout, stream=None):
    stream = sys.stdin if stream is None else stream
    deadline = time.monotonic() + timeout
    data = b''
    while b'\n' not in data:
        remaining = deadline - time.monotonic()
        require(remaining > 0, 'Verification verdict timed out.')
        ready, _, _ = select.select([stream.fileno()], [], [], remaining)
        require(bool(ready), 'Verification verdict timed out.')
        chunk = os.read(stream.fileno(), 65 - len(data))
        require(bool(chunk), 'Verification stdin closed before a verdict.')
        data += chunk
        require(len(data) <= 64, 'Verification verdict exceeds its bound.')
    require(data in (b'commit\n', b'commit\r\n', b'rollback\n', b'rollback\r\n'),
            'Verification verdict must be exactly commit or rollback.')
    return data.strip().decode('ascii')


class Transaction:
    def __init__(self, root, release, controller, *, units_directory=Path('/etc/systemd/system'),
                 ops_owner=(1000, 1000), unit_owner=(0, 0), emit=None, gateway_release=None):
        self.root = root
        self.release = valid_release(release)
        self.gateway_release = None if gateway_release is None else valid_release(gateway_release)
        self.controller = controller
        self.units_directory = units_directory
        self.ops_owner, self.unit_owner = ops_owner, unit_owner
        self.emit = emit or (lambda value: print(json.dumps(value, separators=(',', ':')), flush=True))
        self.candidate = root / 'releases' / release
        self.script = self.candidate / 'deploy/activate.sh'
        self.point = None
        self.state = {}
    def phase(self, name, **details):
        self.state['phase'] = name
        if self.point is not None:
            private_json(self.point / 'manifest.json', self.state)
        self.emit({'phase': name, 'release': self.release, **details})
    def snapshot_units(self):
        destination = self.point / 'units'
        destination.mkdir(mode=0o700)
        result = {}
        for name in UNITS:
            source = self.units_directory / name
            require(source.exists(), 'All three approved service units must already be installed.')
            if source.exists() or source.is_symlink():
                entry = metadata(source)
                require(entry['type'] == 'file', 'A managed unit is not a regular file.')
                atomic_copy(source, destination / name, entry)
                result[name] = entry
            else:
                result[name] = None
        return result
    def install_ops(self):
        entries = self.state['candidateOps']
        for name, entry in entries.items():
            if name == '.':
                continue
            target = self.root / 'deploy' / name
            no_links(target)
            if entry['type'] == 'directory':
                target.mkdir(mode=0o755, exist_ok=True)
                os.chown(target, *self.ops_owner)
            else:
                atomic_copy(self.candidate / 'deploy' / name, target, entry, owner=self.ops_owner)
        for name in UNITS:
            source = self.candidate / 'deploy' / name
            entry = metadata(source)
            require(entry['type'] == 'file', 'The candidate is missing an approved service unit.')
            atomic_copy(source, self.units_directory / name, entry, owner=self.unit_owner)
        self.controller.daemon_reload()
    def restore_ops(self):
        saved = self.state['previousOps']
        for name, entry in saved.items():
            if name == '.':
                continue
            target = self.root / 'deploy' / name
            no_links(target)
            if entry['type'] == 'directory':
                target.mkdir(mode=0o755, exist_ok=True)
            else:
                atomic_copy(self.point / 'ops' / name, target, entry)
        for name, entry in reversed(list(self.state['candidateOps'].items())):
            if name == '.' or name in saved:
                continue
            target = self.root / 'deploy' / name
            if entry['type'] == 'directory':
                with contextlib.suppress(OSError):
                    target.rmdir()
            else:
                with contextlib.suppress(FileNotFoundError):
                    require(target.is_file() and not target.is_symlink(), 'A candidate operation path changed type.')
                    target.unlink()
        for name, entry in reversed(list(saved.items())):
            if entry['type'] == 'directory':
                apply_metadata(self.root / 'deploy' if name == '.' else self.root / 'deploy' / name, entry)
        require(tree_manifest(self.root / 'deploy', skip=PRESERVED) == saved,
                'Previous host operations did not restore exactly.')
        for name, entry in self.state['previousUnits'].items():
            target = self.units_directory / name
            if entry is None:
                with contextlib.suppress(FileNotFoundError):
                    require(target.is_file() and not target.is_symlink(), 'A service unit path changed type.')
                    target.unlink()
            else:
                atomic_copy(self.point / 'units' / name, target, entry)
        self.controller.daemon_reload()
    def restore_profile(self):
        saved = self.state['profile']
        require(tree_manifest(self.point / 'profile') == saved, 'The private rollback profile failed verification.')
        profile = self.root / 'profile'
        no_links(profile)
        require(profile.is_dir(), 'The phase2 profile is unavailable; no previous writer may start.')
        require(not (self.point / 'phase2-profile').exists(), 'The phase2 preservation destination already exists.')
        os.rename(profile, self.point / 'phase2-profile')
        sync_directory(self.root)
        temporary = self.root / ('.profile-restore-' + uuid.uuid4().hex)
        copy_tree(self.point / 'profile', temporary, saved)
        os.rename(temporary, profile)
        sync_directory(self.root)
        require(tree_manifest(profile) == saved, 'The restored live profile failed verification.')
        self.state['profileRestored'] = True
        self.phase('profile-restored')
    def restore_marker(self):
        atomic_copy(self.point / 'previous-current-release.txt', self.root / 'current-release.txt', self.state['previousMarker'])
    def rollback(self):
        self.phase('rollback-started')
        with FileLock(self.root / '.release-update.lock'), FileLock(self.root / '.deployment.lock'):
            self.controller.stop()
            self.restore_profile()
            self.restore_ops()
            self.restore_marker()
            self.phase('previous-ops-restored')
        gateway_args = {} if self.gateway_release is None else {'gateway_release': self.state['previousGatewayRelease']}
        require(self.controller.images(self.state['previousRelease'], **gateway_args) == self.state['previousImages'],
                'The previous image identities changed; rollback writers remain stopped.')
        self.controller.activate(self.state['previousRelease'], self.script, **gateway_args)
        self.controller.inventory(self.state['previousRelease'], **gateway_args)
        self.phase('rolled-back', point=str(self.point))
    def run(self, verdict):
        no_links(self.root)
        require(self.root.is_dir(), 'The deployment root is unavailable.')
        require(self.script.is_file(), 'Run this transaction from an exported, immutable candidate release.')
        candidate_ops = tree_manifest(self.candidate / 'deploy', skip=PRESERVED)
        require(all(name in candidate_ops for name in UNITS), 'The candidate is missing approved service units.')
        release_lock = FileLock(self.root / '.release-update.lock', owner=self.ops_owner)
        guard = None
        paused = False
        candidate_started = False
        point_ready = False
        try:
            guard = UsersLock(self.root)
            with FileLock(self.root / '.deployment.lock', owner=self.ops_owner):
                owner_registry(self.root)
                old = valid_release((self.root / 'current-release.txt').read_text().strip())
                require(old != self.release, 'The candidate must differ from the active release.')
                old_gateway = old if self.gateway_release is None else self.controller.gateway_release()
                old_gateway_args = {} if self.gateway_release is None else {'gateway_release': old_gateway}
                candidate_gateway_args = {} if self.gateway_release is None else {'gateway_release': self.gateway_release}
                self.controller.inventory(old, **old_gateway_args)
                old_images = self.controller.images(old, **old_gateway_args)
                new_images = self.controller.images(self.release, **candidate_gateway_args)
                parent = self.root / 'private/upgrade-points'
                no_links(parent)
                parent.mkdir(mode=0o700, exist_ok=True)
                os.chmod(parent, 0o700)
                self.point = parent / (self.release + '-' + uuid.uuid4().hex)
                self.point.mkdir(mode=0o700)
                self.state = {'version': 1, 'created': dt.datetime.now(dt.timezone.utc).isoformat(),
                    'pid': os.getpid(), 'candidateRelease': self.release, 'previousRelease': old,
                    'previousGatewayRelease': old_gateway, 'candidateGatewayRelease': self.gateway_release or self.release,
                    'previousImages': old_images, 'candidateImages': new_images,
                    'previousMarker': metadata(self.root / 'current-release.txt'),
                    'candidateOps': candidate_ops, 'profileRestored': False}
                atomic_copy(self.root / 'current-release.txt', self.point / 'previous-current-release.txt', self.state['previousMarker'])
                self.phase('pausing', point=str(self.point))
                paused = True
                self.controller.stop()
                self.state['profile'] = tree_manifest(self.root / 'profile')
                self.state['previousOps'] = tree_manifest(self.root / 'deploy', skip=PRESERVED)
                size = sum(item.get('size', 0) for entries in (self.state['profile'], self.state['previousOps'], candidate_ops) for item in entries.values())
                require(shutil.disk_usage(self.root).free > size * 2,
                        'Insufficient free space for a profile point and restoration.')
                copy_tree(self.root / 'profile', self.point / 'profile', self.state['profile'])
                copy_tree(self.root / 'deploy', self.point / 'ops', self.state['previousOps'])
                self.state['previousUnits'] = self.snapshot_units()
                point_ready = True
                self.phase('point-ready')
                # Mark before writes, so an interrupted install restores every candidate path.
                candidate_started = True
                self.phase('installing-ops')
                self.install_ops()
                self.phase('writers-stopped')
            release_lock.close()
            self.phase('activating-candidate')
            self.controller.activate(self.release, self.script, **candidate_gateway_args)
            self.controller.verify(self.release, self.candidate, new_images, **candidate_gateway_args)
            self.phase('await-verdict', point=str(self.point))
            require(verdict() == 'commit', 'The operator requested profile rollback.')
            self.phase('committed', point=str(self.point))
            return {'status': 'committed', 'point': str(self.point)}
        except BaseException as failure:
            release_lock.close()
            if isinstance(failure, UnsafeActivationGroup):
                if guard is not None:
                    guard.retain = True
                with contextlib.suppress(BaseException):
                    self.controller.stop()
                self.phase('recovery-required', point=str(self.point))
                raise
            if candidate_started and point_ready:
                try:
                    with protected_recovery():
                        self.rollback()
                except BaseException:
                    if guard is not None:
                        guard.retain = True
                    with contextlib.suppress(BaseException):
                        self.controller.stop()
                    self.phase('recovery-required', point=str(self.point))
                    raise ReleaseError('Rollback could not finish. Owner writers are stopped and the registry lock is retained for explicit recovery.') from None
                raise ReleaseError('The release was rejected; the prior profile and operations were restored before its writers started.') from None
            if paused:
                self.controller.start_previous()
            if self.point is not None:
                self.phase('aborted-before-candidate', point=str(self.point))
            raise
        finally:
            release_lock.close()
            if guard is not None:
                guard.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('release')
    parser.add_argument('--gateway-release')
    parser.add_argument('--operator-verdict-stdin', action='store_true', required=True)
    parser.add_argument('--verdict-timeout-seconds', type=int, required=True)
    args = parser.parse_args()
    try:
        require(os.geteuid() == 0, 'Run the explicit release transaction as root.')
        require(1 <= args.verdict_timeout_seconds <= 1800, 'An explicit verification timeout between 1 and 1800 seconds is required.')
        candidate_script = ROOT / 'releases' / valid_release(args.release) / 'deploy' / Path(__file__).name
        require(Path(__file__).resolve() == candidate_script, 'Run the script from the immutable candidate release, not live deploy/.')
        def interrupted(_signum, _frame):
            raise ReleaseInterrupted('The release transaction was interrupted.')
        for signum in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            signal.signal(signum, interrupted)
        transaction = Transaction(ROOT, args.release, SystemController(ROOT), gateway_release=args.gateway_release)
        transaction.run(lambda: read_verdict(args.verdict_timeout_seconds))
        return 0
    except (ReleaseError, OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        # No captured diagnostics or private data are printed.
        sys.stderr.write('Owner release transaction failed. Consult its private point manifest and service health before any further activation.\n')
        return 1


if __name__ == '__main__':
    sys.exit(main())
