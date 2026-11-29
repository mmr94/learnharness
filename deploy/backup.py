#!/usr/bin/env python3
"""Administrator-only encrypted backups. No production defaults or activation.

Restore only stages a NEW isolated directory; it never switches live profiles.
All subprocess errors are deliberately reported without captured secret output.
"""
from __future__ import annotations

import argparse
import base64
import contextlib
import dataclasses
import datetime as dt
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import signal
import stat
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import uuid

PRODUCTION_ROOT = Path('/var/www/learnharness')
GATEWAY_UNIT = 'learnharness-gateway.service'
ID = re.compile(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\Z')
UNIT = re.compile(r'learnharness-runtime@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.service\Z')
ARCHIVE = re.compile(r'learnharness-\d{8}T\d{6}Z-[a-f0-9]{32}\.tar\.zst\.gpg\Z')
SOURCE_PATHS = ('profile', 'profiles', 'accounts', 'gateway-state', 'private/network-subnets.txt',
                'private/network-guard-owner', 'deploy', 'current-release.txt')
EXTERNAL_UNITS = ('learnharness-runtime@.service', 'learnharness-network-guard.service', GATEWAY_UNIT)
OPTIONAL_UNITS = ('learnharness-backup.service', 'learnharness-backup.timer')
MAX_MANIFEST = 4 * 1024 * 1024
MAX_ENTRIES = 100000


class BackupError(Exception):
    """Messages contain no source contents, secrets or subprocess stderr."""


class BackupInterrupted(BackupError):
    pass


@contextlib.contextmanager
def bounded_operation(seconds):
    previous = {sig: signal.getsignal(sig) for sig in (signal.SIGALRM, signal.SIGTERM, signal.SIGINT)}
    def interrupted(_signum, _frame): raise BackupInterrupted('Backup administration was interrupted; recovery state is private.')
    for sig in previous: signal.signal(sig, interrupted)
    old_alarm = signal.setitimer(signal.ITIMER_REAL, seconds)
    started = time.monotonic()
    try: yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        for sig, handler in previous.items(): signal.signal(sig, handler)
        if old_alarm[0]: signal.setitimer(signal.ITIMER_REAL, max(0.001, old_alarm[0] - (time.monotonic() - started)), old_alarm[1])


def fail(message):
    raise BackupError(message)


def private_regular(path, *, max_size=None):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_mode & 0o077:
        fail('Expected a private, regular, unlinked file.')
    if max_size is not None and info.st_size > max_size:
        fail('Private metadata exceeds its size limit.')
    return info


def no_symlink_components(path):
    if not path.is_absolute() or '..' in path.parts:
        fail('Paths must be absolute and normalized.')
    for parent in reversed((path, *path.parents)):
        if parent.exists() or parent.is_symlink():
            if parent.is_symlink():
                fail('Symbolic links are not allowed in administrative paths.')


def inside(path, parent):
    return path == parent or parent in path.parents


@dataclasses.dataclass(frozen=True)
class Config:
    root: Path
    destination: Path
    fingerprint: str
    gnupg_home: Path
    keep_daily: int
    keep_weekly: int
    max_bytes: int
    min_free_bytes: int
    max_restore_bytes: int
    timeout: int

    @classmethod
    def parse(cls, value, *, fixture=False, restoring=False):
        fields = {'root', 'destination', 'recipientFingerprint', 'gnupgHome', 'keepDaily',
                  'keepWeekly', 'maxBytes', 'minFreeBytes', 'maxRestoreBytes', 'timeoutSeconds'}
        if not isinstance(value, dict) or set(value) != fields:
            fail('A complete, explicit backup configuration is required.')
        for key in ('root', 'destination', 'gnupgHome'):
            if not isinstance(value[key], str): fail('Administrative paths must be explicit strings.')
        root, destination, home = (Path(value[k]) for k in ('root', 'destination', 'gnupgHome'))
        for path in (root, destination, home):
            if not path.is_absolute() or '..' in path.parts: fail('Administrative paths must be absolute and normalized.')
        for path in ((home,) if restoring else (root, destination, home)): no_symlink_components(path)
        if not fixture and root != PRODUCTION_ROOT: fail('The production root is fixed.')
        if not restoring and (not root.is_dir() or root.stat().st_mode & 0o022):
            fail('The deployment root must exist and not be writable by other users.')
        if not restoring and (not destination.is_dir() or destination.stat().st_mode & 0o077):
            fail('The explicitly selected destination must exist with mode 0700.')
        if not home.is_dir() or home.stat().st_mode & 0o077:
            fail('The explicitly selected GPG home must exist with mode 0700.')
        protected = [root / p for p in ('profile', 'profiles', 'accounts', 'gateway-state', 'deploy', 'private', 'releases')]
        if any(inside(destination, p) or inside(p, destination) for p in protected):
            fail('The backup destination overlaps live or public application paths.')
        if inside(destination, home) or inside(home, destination): fail('GPG keys cannot overlap backup storage.')
        public = [root / 'public', root / '.next', Path('/usr/share/nginx/html'), Path('/var/www/html')]
        if any(inside(destination, p) for p in public): fail('The backup destination cannot be a public directory.')
        fingerprint = value['recipientFingerprint']
        if not isinstance(fingerprint, str) or not re.fullmatch(r'(?:[A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})', fingerprint):
            fail('An exact GPG fingerprint is required.')
        for key in ('keepDaily', 'keepWeekly', 'maxBytes', 'minFreeBytes', 'maxRestoreBytes', 'timeoutSeconds'):
            if type(value[key]) is not int or value[key] < 0: fail('Backup limits and retention must be explicit nonnegative integers.')
        if not 1 <= value['keepDaily'] + value['keepWeekly'] <= 10000: fail('Retention must keep at least one archive and be bounded.')
        if min(value['maxBytes'], value['maxRestoreBytes']) < 1024 or not 1 <= value['timeoutSeconds'] <= 600:
            fail('Archive limits or timeout are invalid.')
        return cls(root, destination, fingerprint.upper(), home, value['keepDaily'], value['keepWeekly'],
                   value['maxBytes'], value['minFreeBytes'], value['maxRestoreBytes'], value['timeoutSeconds'])

    @classmethod
    def load(cls, file, *, restoring=False):
        private_regular(file, max_size=16384)
        with file.open() as stream: value = json.load(stream)
        return cls.parse(value, restoring=restoring)


def atomic_json(path, value):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if path.exists() and not stat.S_ISREG(path.lstat().st_mode): fail('Cannot replace nonregular private metadata.')
    fd, name = tempfile.mkstemp(prefix='.' + path.name + '.', dir=path.parent)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, 'w') as stream:
            json.dump(value, stream, separators=(',', ':'), ensure_ascii=False)
            stream.write('\n'); stream.flush(); os.fsync(stream.fileno())
        os.replace(name, path)
        directory = os.open(path.parent, os.O_RDONLY)
        try: os.fsync(directory)
        finally: os.close(directory)
    finally:
        with contextlib.suppress(FileNotFoundError): os.unlink(name)


def read_json(path, limit=MAX_MANIFEST):
    private_regular(path, max_size=limit)
    with path.open() as stream: return json.load(stream)


def run(command, timeout):
    try:
        result = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=timeout, check=False)
    except (OSError, subprocess.TimeoutExpired): fail('An administrative command failed or timed out.')
    if result.returncode: fail('An administrative command failed.')
    return result.stdout


def process_identity(pid=None):
    pid = os.getpid() if pid is None else pid
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return None
    except PermissionError:
        fail('Cannot prove the pause journal owner has exited.')
    try:
        boot = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
        fields = Path(f'/proc/{pid}/stat').read_text().rsplit(')', 1)[1].split()
        start = fields[19]
    except FileNotFoundError:
        fail('Backup pause/recovery requires Linux process and boot identities.')
    return {'pid': pid, 'boot': boot, 'start': start}


@contextlib.contextmanager
def file_lock(path):
    no_symlink_components(path)
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode): fail('Administrative lock must be regular.')
        try: fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError: fail('Another administrator operation is in progress.')
        yield
    finally: os.close(fd)


@contextlib.contextmanager
def users_lock(root):
    path = root / 'accounts/users.json.lock'
    try: fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError: fail('The users registry is being modified; no stale lock is removed automatically.')
    identity = os.fstat(fd)
    try: yield {'dev': identity.st_dev, 'ino': identity.st_ino, 'ctimeNs': identity.st_ctime_ns, 'size': identity.st_size, 'mode': stat.S_IMODE(identity.st_mode)}
    finally:
        os.close(fd)
        current = path.lstat()
        if (current.st_dev, current.st_ino) != (identity.st_dev, identity.st_ino) or not stat.S_ISREG(current.st_mode):
            fail('The users registry lock identity changed.')
        # Keep the identical registry lock whenever interrupted pause state exists.
        # Recovery adopts this inode rather than deleting and recreating it.
        if not (root / 'private/backup-pause.json').exists(): path.unlink()


def valid_unit(unit):
    return unit == GATEWAY_UNIT or bool(UNIT.fullmatch(unit))


class SystemController:
    """Only exact labelled LearnHarness containers and their systemd units."""
    def __init__(self, config): self.config = config

    def command(self, args): return run(args, self.config.timeout)

    def inventory(self):
        ids = self.command(['docker', 'ps', '-aq', '--filter', 'label=learnharness.user']).decode().split()
        containers = json.loads(self.command(['docker', 'inspect', *ids])) if ids else []
        gateway = json.loads(self.command(['docker', 'inspect', 'learnharness-account-gateway']))[0]
        entries = []
        for container in containers:
            identity = container.get('Config', {}).get('Labels', {}).get('learnharness.user', '')
            if not ID.fullmatch(identity) or container.get('Name') != '/learnharness-user-' + identity:
                fail('An unexpected labelled runtime prevents a coherent pause.')
            profile = self.config.root / ('profile' if identity == 'owner' else 'profiles/' + identity)
            mounts = container.get('Mounts', [])
            expected = {(str(profile), '/profile', True)}
            status_leaf = self.config.root / 'gateway-state/account-status' / identity
            allowed = expected | {(str(status_leaf), '/account-status', False)}
            actual = {(m.get('Source'), m.get('Destination'), m.get('RW')) for m in mounts}
            if not expected.issubset(actual) or not actual.issubset(allowed) or len(actual) != len(mounts):
                fail('A runtime mount is outside its dedicated profile/status leaf.')
            entries.append(('learnharness-runtime@' + identity + '.service', container))
        if gateway.get('Name') != '/learnharness-account-gateway' or gateway.get('Config', {}).get('Labels', {}).get('learnharness.gateway') != 'accounts':
            fail('The gateway is missing its exact ownership label.')
        expected_mounts = {(str(self.config.root / 'accounts'), '/accounts', False), (str(self.config.root / 'gateway-state'), '/state', True)}
        gateway_mounts = gateway.get('Mounts', [])
        if {(m.get('Source'), m.get('Destination'), m.get('RW')) for m in gateway_mounts} != expected_mounts or len(gateway_mounts) != 2 or gateway.get('HostConfig', {}).get('NetworkMode') != 'host':
            fail('The gateway mounts or network are outside its dedicated contract.')
        entries.append((GATEWAY_UNIT, gateway))
        active = []
        image_records = []
        for unit, container in entries:
            if container.get('HostConfig', {}).get('RestartPolicy', {}).get('Name') != 'no':
                fail('Backup requires systemd-owned containers with Docker restart=no.')
            result = subprocess.run(['systemctl', 'is-active', '--quiet', unit], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=self.config.timeout)
            is_active = result.returncode == 0
            if container.get('State', {}).get('Running') and not is_active:
                fail('A running container without its active unit cannot be paused safely.')
            if is_active: active.append(unit)
            image_records.append({'unit': unit, 'image': container.get('Config', {}).get('Image'), 'imageId': container.get('Image')})
        # A rogue active runtime unit without an inspectable owned container is unsafe.
        listing = self.command(['systemctl', 'list-units', '--all', '--type=service', '--plain', '--no-legend', 'learnharness-runtime@*.service']).decode()
        known = {u for u, _ in entries}
        for line in listing.splitlines():
            fields = line.split()
            if len(fields) >= 4 and fields[2] == 'active' and fields[0] not in known:
                fail('An active runtime unit has no verified owned container.')
        return sorted(active, key=lambda u: (u != GATEWAY_UNIT, u)), image_records

    def validate(self, units):
        if any(not valid_unit(u) for u in units) or len(units) != len(set(units)): fail('Invalid pause journal units.')
        # Inventory validates every discovered unit/container before any restart.
        _, images = self.inventory()
        if not set(units).issubset({v['unit'] for v in images}): fail('A paused service no longer has a verified container.')

    def stop(self, unit): self.command(['systemctl', 'stop', unit])
    def start(self, unit): self.command(['systemctl', 'start', unit])

    def healthy(self, unit):
        name = 'learnharness-account-gateway' if unit == GATEWAY_UNIT else 'learnharness-user-' + UNIT.fullmatch(unit).group(1)
        deadline = time.monotonic() + self.config.timeout
        while time.monotonic() < deadline:
            value = json.loads(self.command(['docker', 'inspect', name]))[0]
            if value.get('State', {}).get('Health', {}).get('Status') == 'healthy': return
            time.sleep(0.5)
        fail('A previously active LearnHarness service did not recover healthy.')

    def external_files(self):
        names = [*EXTERNAL_UNITS, *(n for n in OPTIONAL_UNITS if (Path('/etc/systemd/system') / n).exists())]
        return [(Path('/etc/systemd/system') / name, 'system/units/' + name) for name in names]


def gpg_arguments(config):
    return ['gpg', '--no-options', '--homedir', str(config.gnupg_home), '--batch', '--no-tty']



def encryption_arguments(config):
    return [*gpg_arguments(config), '--trust-model', 'always', '--recipient', config.fingerprint,
            '--cipher-algo', 'AES256', '--compress-algo', 'none', '--encrypt']


def check_recipient(config):
    output = run([*gpg_arguments(config), '--with-colons', '--list-keys', config.fingerprint], config.timeout)
    records = [line.split(':') for line in output.decode().splitlines()]
    fingerprints = [record[9] for record in records if record[0] == 'fpr' and len(record) > 9]
    if config.fingerprint not in fingerprints: fail('The exact backup recipient is not present.')
    # GnuPG DETAILS field 12 marks a locally disabled primary key with D.
    # --trust-model always can override that local disable during encryption,
    # so enforce it explicitly (including the deprecated validity=d form).
    if any(record[0] == 'pub' and len(record) > 11 and ('D' in record[11] or record[1].startswith('d')) for record in records):
        fail('The configured GPG recipient cannot encrypt before the service pause.')
    secrets = run([*gpg_arguments(config), '--with-colons', '--list-secret-keys'], config.timeout)
    if any(line.startswith(b'sec:') or line.startswith(b'ssb:') for line in secrets.splitlines()):
        fail('Backup encryption must use a public-only GPG home.')
    # Let GPG validate expiration, revocation, disabled keys and its own linked
    # encryption-subkey selection with the same options as the real pipeline.
    # Only an empty synthetic input is encrypted; no user data is read or kept.
    try:
        probe = subprocess.run(encryption_arguments(config), input=b'', stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, timeout=config.timeout, check=False)
    except (OSError, subprocess.TimeoutExpired):
        fail('The configured GPG recipient cannot encrypt before the service pause.')
    if probe.returncode:
        fail('The configured GPG recipient cannot encrypt before the service pause.')


def member_name(name):
    if not isinstance(name, str) or not name or '\\' in name or ':' in name:
        fail('Unsafe archive member name.')
    pure = PurePosixPath(name)
    if pure.is_absolute() or any(p in ('', '.', '..') for p in name.split('/')) or str(pure) != name:
        fail('Unsafe archive member name.')
    return name


def collect_files(config, external):
    files = []
    def collect(path, name):
        if name == 'gateway-state/account-status' or name.startswith('deploy/') and ('__pycache__' in PurePosixPath(name).parts or name.endswith('.pyc')): return
        info = path.lstat()
        if stat.S_ISDIR(info.st_mode):
            for item in sorted(path.iterdir(), key=lambda p: p.name):
                if (name == 'accounts' and item.name == 'users.json.lock') or (name == 'private' and item.name.startswith('.network-subnets.')):
                    continue
                collect(item, name + '/' + item.name)
        elif stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
            member_name(name)
            files.append((path, name, info))
            if len(files) > MAX_ENTRIES: fail('Too many source files.')
        else: fail('A source contains a symbolic link, hard link or special file.')
    for relative in SOURCE_PATHS:
        path = config.root / relative
        if path.exists() or path.is_symlink(): collect(path, relative)
        elif relative in ('profile', 'accounts', 'gateway-state', 'deploy', 'current-release.txt'):
            fail('A required deployment source is missing.')
    for path, name in external:
        if not path.is_file(): fail('A required LearnHarness unit file is missing.')
        collect(path, name)
    if len(files) > MAX_ENTRIES: fail('Too many source files.')
    return files


def digest_file(path):
    result = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''): result.update(chunk)
    return result.hexdigest()


def storage_check(config, estimate):
    used = 0
    for item in config.destination.iterdir():
        info = item.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1: fail('Backup storage contains an unexpected entry.')
        used += info.st_size
    if used + estimate > config.max_bytes: fail('Backup quota cannot fit a new archive without deleting existing backups.')
    if shutil.disk_usage(config.destination).free - estimate < config.min_free_bytes:
        fail('The selected destination has insufficient free space.')
    return config.max_bytes - used - 16384  # Reserve bounded sidecar metadata.


def directory_names(config):
    names = set()
    def walk(path, name):
        if name == 'gateway-state/account-status' or name.startswith('deploy/') and '__pycache__' in PurePosixPath(name).parts: return
        if path.is_dir():
            names.add(name)
            if len(names) > MAX_ENTRIES: fail('Too many source directories.')
            for child in path.iterdir(): walk(child, name + '/' + child.name)
    for relative in SOURCE_PATHS:
        path = config.root / relative
        if path.exists(): walk(path, relative)
    if len(names) > MAX_ENTRIES: fail('Too many source directories.')
    return sorted(names)


def manifest_for(config, files, images):
    release_path = config.root / 'current-release.txt'
    release = release_path.read_text().strip()
    if not re.fullmatch(r'[A-Za-z0-9._-]{1,100}', release): fail('The active release marker is invalid.')
    entries = {}
    for path, name, info in files:
        entries[name] = {'size': info.st_size, 'mode': stat.S_IMODE(info.st_mode), 'sha256': digest_file(path)}
    return {'version': 1, 'created': dt.datetime.now(dt.timezone.utc).isoformat(), 'release': release,
            'images': images, 'files': entries, 'directories': directory_names(config)}


class HashReader:
    def __init__(self, stream): self.stream, self.digest = stream, hashlib.sha256()
    def read(self, size=-1):
        value = self.stream.read(size); self.digest.update(value); return value


def encrypted_archive(config, files, manifest, output, byte_limit):
    """No clear archive on disk. A bounded consumer drains encrypted output."""
    processes = []
    errors = []
    flags = {'timed_out': False}
    def terminate():
        for process in processes:
            with contextlib.suppress(ProcessLookupError): process.kill()
    def timeout(): flags['timed_out'] = True; terminate()
    zstd = subprocess.Popen(['zstd', '-q', '-c', '-T1'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    processes.append(zstd)
    try:
        gpg = subprocess.Popen(encryption_arguments(config),
                               stdin=zstd.stdout, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        processes.append(gpg); zstd.stdout.close()
        def consume():
            total = 0
            try:
                for chunk in iter(lambda: gpg.stdout.read(65536), b''):
                    total += len(chunk)
                    if total > byte_limit or shutil.disk_usage(config.destination).free - len(chunk) < config.min_free_bytes:
                        fail('The encrypted output exceeded its storage bound.')
                    output.write(chunk)
            except BaseException as error:
                errors.append(error); terminate()
        consumer = threading.Thread(target=consume, daemon=True)
        consumer.start()
        timer = threading.Timer(config.timeout, timeout); timer.start()
        try:
            with tarfile.open(fileobj=zstd.stdin, mode='w|', format=tarfile.PAX_FORMAT) as archive:
                header = json.dumps(manifest, separators=(',', ':'), ensure_ascii=False).encode()
                if len(header) > MAX_MANIFEST: fail('The archive manifest is too large.')
                member = tarfile.TarInfo('manifest.json'); member.size = len(header); member.mode = 0o600
                archive.addfile(member, io.BytesIO(header))
                for path, name, original in files:
                    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
                    with os.fdopen(fd, 'rb') as stream:
                        before = os.fstat(stream.fileno())
                        if (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns) != (original.st_dev, original.st_ino, original.st_size, original.st_mtime_ns):
                            fail('A source changed during the coherent snapshot.')
                        member = tarfile.TarInfo(name); member.size = before.st_size
                        member.mode = stat.S_IMODE(before.st_mode) & 0o777
                        reader = HashReader(stream); archive.addfile(member, reader)
                        if reader.digest.hexdigest() != manifest['files'][name]['sha256']:
                            fail('A source changed while the archive was being written.')
            zstd.stdin.close()
            statuses = [p.wait(timeout=config.timeout) for p in processes]
            consumer.join(timeout=config.timeout)
            if consumer.is_alive() or flags['timed_out'] or any(statuses) or errors:
                fail('Archive encryption or compression failed; nothing was published.')
            output.flush(); os.fsync(output.fileno())
        finally:
            timer.cancel(); terminate()
            for process in processes:
                with contextlib.suppress(subprocess.TimeoutExpired): process.wait(timeout=5)
            consumer.join(timeout=5)
    except (OSError, BrokenPipeError, subprocess.TimeoutExpired):
        fail('Archive encryption or compression failed; nothing was published.')
    finally:
        terminate()
        for process in processes:
            for pipe in (process.stdin, process.stdout):
                if pipe:
                    with contextlib.suppress(OSError): pipe.close()


def journal_path(config): return config.root / 'private/backup-pause.json'


def resume(controller, units):
    errors = []
    ordered = sorted(units, key=lambda u: (u == GATEWAY_UNIT, u))
    with bounded_operation(45):
        for unit in ordered:
            try: controller.start(unit)
            except BackupInterrupted: raise
            except Exception: errors.append(unit)
        for unit in ordered:
            try: controller.healthy(unit)
            except BackupInterrupted: raise
            except Exception: errors.append(unit)
    if errors: fail('Some previously active LearnHarness services could not recover; the private journal was retained.')


def journal(config, units, lock_identity, draft=None):
    return {'version': 1, 'root': str(config.root), 'owner': process_identity(),
            'usersLock': lock_identity, 'units': units, 'draft': draft}


def discard_owned_draft(config, value):
    draft = value.get('draft')
    if draft is None: return True
    path = config.destination / draft['name']
    try: info = path.lstat()
    except FileNotFoundError: return True
    if stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and (info.st_dev, info.st_ino) == (draft['dev'], draft['ino']):
        path.unlink(); return True
    return False


def validate_journal(config, value):
    if not isinstance(value, dict) or set(value) != {'version', 'root', 'owner', 'usersLock', 'units', 'draft'} or value['version'] != 1 or value['root'] != str(config.root):
        fail('The pause journal is invalid.')
    owner, identity, units = value['owner'], value['usersLock'], value['units']
    if not isinstance(owner, dict) or set(owner) != {'pid', 'boot', 'start'} or type(owner['pid']) is not int or not 1 <= owner['pid'] <= 2147483647 or not all(isinstance(owner[k], str) and owner[k] for k in ('boot', 'start')):
        fail('The pause journal process identity is invalid.')
    if not isinstance(identity, dict) or set(identity) != {'dev', 'ino', 'ctimeNs', 'size', 'mode'} or any(type(x) is not int or x < 0 for x in identity.values()):
        fail('The pause journal lock identity is invalid.')
    if not isinstance(units, list) or len(units) > 101 or any(not isinstance(u, str) or not valid_unit(u) for u in units) or len(units) != len(set(units)):
        fail('The pause journal service list is invalid.')
    draft = value['draft']
    if draft is not None and (not isinstance(draft, dict) or set(draft) != {'name', 'dev', 'ino'} or not isinstance(draft['name'], str) or not draft['name'].startswith('.') or not draft['name'].endswith('.part') or not ARCHIVE.fullmatch(draft['name'][1:-5]) or any(type(draft[k]) is not int or draft[k] < 0 for k in ('dev', 'ino'))):
        fail('Invalid draft identity in pause journal.')
    return value


@contextlib.contextmanager
def adopt_orphan_users_lock(config, value):
    current_owner = process_identity(value['owner']['pid'])
    if current_owner == value['owner']:
        fail('The pause journal owner is still running; recovery is refused.')
    lock = config.root / 'accounts/users.json.lock'
    try: descriptor = os.open(lock, os.O_RDWR | os.O_NOFOLLOW)
    except OSError: fail('The recorded registry lock is unavailable; inspect it before recovery.')
    try:
        info = os.fstat(descriptor)
        actual = {'dev': info.st_dev, 'ino': info.st_ino, 'ctimeNs': info.st_ctime_ns, 'size': info.st_size, 'mode': stat.S_IMODE(info.st_mode)}
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or actual != value['usersLock']:
            fail('The registry lock belongs to another operation; recovery is refused.')
        # This update cannot invalidate the lock identity: no writes to the lock.
        value = {**value, 'owner': process_identity()}
        atomic_json(journal_path(config), value)
        yield
    finally:
        os.close(descriptor)
        # A failed or interrupted recovery preserves both journal and same inode.
        if not journal_path(config).exists():
            current = lock.lstat()
            if (current.st_dev, current.st_ino) != (info.st_dev, info.st_ino):
                fail('The adopted registry lock changed during recovery.')
            lock.unlink()


def recover(config, controller):
    with bounded_operation(config.timeout), file_lock(config.root / '.release-update.lock'):
        path = journal_path(config)
        if not path.exists(): return {'recovered': 0}
        value = validate_journal(config, read_json(path))
        with adopt_orphan_users_lock(config, value), file_lock(config.root / '.deployment.lock'):
            controller.validate(value['units'])
            resume(controller, value['units'])
            removed = discard_owned_draft(config, value)
            path.unlink()
            return {'recovered': len(value['units']), 'draftDiscarded': removed}


def dry_run(config, controller):
    check_recipient(config)
    units, images = controller.inventory()
    files = collect_files(config, controller.external_files())
    if sum(info.st_size for _, _, info in files) > config.max_restore_bytes: fail('The source exceeds the configured restore size bound.')
    estimate = sum(info.st_size + 1024 for _, _, info in files) + 2 * 1024 * 1024
    storage_check(config, estimate)
    return {'files': len(files), 'sourceBytes': sum(info.st_size for _, _, info in files),
            'estimatedMaximumBytes': estimate, 'servicesToPause': len(units), 'dryRun': True}


def prune(config):
    entries = []
    for sidecar in config.destination.glob('learnharness-*.tar.zst.gpg.json'):
        try:
            value = read_json(sidecar, 16384)
            name = sidecar.name[:-5]
            if not ARCHIVE.fullmatch(name) or set(value) != {'version', 'archive', 'created', 'sha256', 'bytes', 'release'} or value['version'] != 1 or value['archive'] != name:
                continue
            archive = config.destination / name
            info = private_regular(archive)
            if info.st_size != value['bytes'] or digest_file(archive) != value['sha256']: continue
            created = dt.datetime.fromisoformat(value['created'])
            if created.tzinfo is None: continue
            entries.append((created, archive, sidecar))
        except (OSError, ValueError, TypeError, BackupError): continue
    entries.sort(reverse=True)
    retained, days, weeks = set(), set(), set()
    for created, archive, _ in entries:
        day, week = created.date(), created.isocalendar()[:2]
        if day not in days and len(days) < config.keep_daily: retained.add(archive); days.add(day)
        if week not in weeks and len(weeks) < config.keep_weekly: retained.add(archive); weeks.add(week)
    if entries: retained.add(entries[0][1])
    removed = 0
    for _, archive, sidecar in entries:
        if archive not in retained:
            archive.unlink(); sidecar.unlink(); removed += 1
    return removed


def backup(config, controller):
    with bounded_operation(config.timeout):
        return _backup(config, controller)


def _backup(config, controller):
    check_recipient(config)
    path = journal_path(config)
    if path.exists(): fail('An interrupted pause requires explicit recovery first.')
    with file_lock(config.root / '.release-update.lock'), users_lock(config.root) as identity, file_lock(config.root / '.deployment.lock'):
        if path.exists(): fail('An interrupted pause requires explicit recovery first.')
        units, images = controller.inventory()
        files = collect_files(config, controller.external_files())
        if sum(info.st_size for _, _, info in files) > config.max_restore_bytes: fail('The source exceeds the configured restore size bound.')
        estimate = sum(info.st_size + 1024 for _, _, info in files) + 2 * 1024 * 1024
        byte_limit = storage_check(config, estimate)
        timestamp = dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
        name = f'learnharness-{timestamp}-{uuid.uuid4().hex}.tar.zst.gpg'
        draft = config.destination / ('.' + name + '.part')
        final = config.destination / name
        success = False
        paused = False
        resuming = False
        draft_info = None
        try:
            with draft.open('xb') as output:
                os.chmod(draft, 0o600)
                info = os.fstat(output.fileno())
                draft_info = {'name': draft.name, 'dev': info.st_dev, 'ino': info.st_ino}
            atomic_json(path, journal(config, units, identity, draft_info)); paused = True
            for unit in units: controller.stop(unit)
            files = collect_files(config, controller.external_files())
            if sum(info.st_size for _, _, info in files) > config.max_restore_bytes:
                fail('The stable snapshot exceeds the configured restore size bound.')
            storage_check(config, sum(info.st_size + 1024 for _, _, info in files) + 2 * 1024 * 1024)
            manifest = manifest_for(config, files, images)
            fd = os.open(draft, os.O_WRONLY | os.O_NOFOLLOW)
            with os.fdopen(fd, 'wb') as output:
                info = os.fstat(output.fileno())
                if (info.st_dev, info.st_ino) != (draft_info['dev'], draft_info['ino']) or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                    fail('The encrypted draft identity changed.')
                encrypted_archive(config, files, manifest, output, byte_limit)
            resuming = True
            resume(controller, units); paused = False
            os.replace(draft, final)
            metadata = {'version': 1, 'archive': name, 'created': manifest['created'], 'sha256': digest_file(final),
                        'bytes': final.stat().st_size, 'release': manifest['release']}
            atomic_json(config.destination / (name + '.json'), metadata)
            path.unlink()
            success = True
            removed = prune(config)
            return {'archive': name, 'bytes': metadata['bytes'], 'servicesResumed': len(units), 'pruned': removed}
        finally:
            if paused and not resuming:
                resume(controller, units)
                path.unlink()
            if not success and draft_info is not None:
                discard_owned_draft(config, {'draft': draft_info})


def validate_manifest(value):
    if not isinstance(value, dict) or set(value) != {'version', 'created', 'release', 'images', 'files', 'directories'} or value['version'] != 1 or not isinstance(value['files'], dict) or len(value['files']) > MAX_ENTRIES:
        fail('Invalid archive manifest.')
    if not isinstance(value['release'], str) or not re.fullmatch(r'[A-Za-z0-9._-]{1,100}', value['release']): fail('Invalid archived release.')
    directories = value['directories']
    if not isinstance(directories, list) or len(directories) > MAX_ENTRIES or any(not isinstance(n, str) for n in directories) or len(directories) != len(set(directories)): fail('Invalid directory metadata.')
    for name in directories: member_name(name)
    for name, entry in value['files'].items():
        member_name(name)
        if name == 'manifest.json' or not isinstance(entry, dict) or set(entry) != {'size', 'mode', 'sha256'} or type(entry['size']) is not int or entry['size'] < 0 or type(entry['mode']) is not int or not 0 <= entry['mode'] <= 0o777 or not isinstance(entry['sha256'], str) or not re.fullmatch('[a-f0-9]{64}', entry['sha256']):
            fail('Invalid archive file metadata.')
    return value




def rotate_account_authorities(stage):
    file = stage / 'accounts/users.json'
    if not file.is_file(): fail('Restoration requires the private accounts registry.')
    value = read_json(file)
    if not isinstance(value, dict) or set(value) != {'version', 'users'} or value['version'] != 1 or not isinstance(value['users'], list) or len(value['users']) > 100:
        fail('Restored accounts registry is invalid.')
    ids, names, ports = set(), set(), set()
    for user in value['users']:
        if not isinstance(user, dict) or set(user) != {'id', 'username', 'passwordHash', 'enabled', 'sessionVersion', 'upstreamPort'}:
            fail('Restored account schema is invalid.')
        identity, name, port, version = user['id'], user['username'], user['upstreamPort'], user['sessionVersion']
        if not isinstance(identity, str) or not ID.fullmatch(identity) or identity in {'__proto__', 'prototype', 'constructor'} or not isinstance(name, str) or not re.fullmatch(r'[a-z0-9][a-z0-9._-]{1,63}', name) or name in {'__proto__', 'prototype', 'constructor'}:
            fail('Restored account identity is invalid.')
        if type(port) is not int or not ((identity == 'owner' and port == 4109) or (identity != 'owner' and 4200 <= port <= 4299)) or type(version) is not int or not 1 <= version < 9007199254740991 or type(user['enabled']) is not bool:
            fail('Restored account authority cannot be safely incremented.')
        encoded = user['passwordHash']
        match = re.fullmatch(r'scrypt\$65536\$8\$1\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{86})', encoded) if isinstance(encoded, str) else None
        if not match: fail('Restored password hash is invalid.')
        for text, size in zip(match.groups(), (16, 64)):
            decoded = base64.b64decode(text + '==', altchars=b'-_', validate=True)
            if len(decoded) != size or base64.urlsafe_b64encode(decoded).decode().rstrip('=') != text:
                fail('Restored password hash encoding is invalid.')
        if identity in ids or name in names or port in ports: fail('Restored accounts are not unique.')
        ids.add(identity); names.add(name); ports.add(port)
        user['sessionVersion'] += 1
    atomic_json(file, value)
    return len(value['users'])


class LimitedReader:
    def __init__(self, stream, limit): self.stream, self.limit, self.total = stream, limit, 0
    def read(self, size=-1):
        value = self.stream.read(size)
        self.total += len(value)
        if self.total > self.limit: fail('Decompressed archive exceeds its bounded data/header allowance.')
        return value


def restore(config, archive_path, target):
    no_symlink_components(archive_path); no_symlink_components(target)
    private_regular(archive_path)
    if target.exists() or target.is_symlink() or not target.parent.is_dir(): fail('Restore requires a new isolated target with an existing parent.')
    if inside(target, config.root) or inside(config.root, target) or inside(target, config.destination) or inside(target, config.gnupg_home):
        fail('Restore cannot overlap the live deployment, backup storage or keyring.')
    stage = Path(tempfile.mkdtemp(prefix='.learnharness-restore-', dir=target.parent)); os.chmod(stage, 0o700)
    processes = []
    flags = {'timed_out': False}
    def terminate():
        for process in processes:
            with contextlib.suppress(ProcessLookupError): process.kill()
    def timeout(): flags['timed_out'] = True; terminate()
    timer = threading.Timer(config.timeout, timeout)
    try:
        gpg = subprocess.Popen([*gpg_arguments(config), '--decrypt', str(archive_path)], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        processes.append(gpg)
        zstd = subprocess.Popen(['zstd', '-q', '-d', '-c'], stdin=gpg.stdout, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        processes.append(zstd); gpg.stdout.close(); timer.start()
        manifest = None; seen = set(); total = 0
        decoded = LimitedReader(zstd.stdout, config.max_restore_bytes + 3 * MAX_MANIFEST + 2048 * MAX_ENTRIES + 10240)
        with tarfile.open(fileobj=decoded, mode='r|') as archive:
            for member in archive:
                name = member_name(member.name)
                if name in seen or not member.isreg() or member.issparse() or member.size < 0:
                    fail('Unsupported, duplicate or special archive member.')
                seen.add(name)
                if len(seen) > MAX_ENTRIES + 1: fail('Archive has too many entries.')
                if name == 'manifest.json':
                    if manifest is not None or len(seen) != 1 or member.size > MAX_MANIFEST: fail('Archive manifest must be first and bounded.')
                    manifest = validate_manifest(json.loads(archive.extractfile(member).read()))
                    if sum(e['size'] for e in manifest['files'].values()) > config.max_restore_bytes:
                        fail('Archive exceeds the configured restore bound.')
                    continue
                if manifest is None or name not in manifest['files']: fail('Archive contains an unlisted file.')
                expected = manifest['files'][name]
                if member.size != expected['size']: fail('Archive file size disagrees with its manifest.')
                total += member.size
                if total > config.max_restore_bytes: fail('Archive exceeds the configured restore bound.')
                destination = stage.joinpath(*PurePosixPath(name).parts)
                destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                digest = hashlib.sha256()
                with destination.open('xb') as output:
                    source = archive.extractfile(member)
                    for chunk in iter(lambda: source.read(65536), b''):
                        digest.update(chunk); output.write(chunk)
                    output.flush(); os.fsync(output.fileno())
                os.chmod(destination, (expected['mode'] & 0o700) | 0o600)
                if digest.hexdigest() != expected['sha256']: fail('Archive file checksum is invalid.')
            # Check buffered tar padding too, then drain through the size limiter
            # to the cryptographic end marker. A valid prefix is insufficient.
            for chunk in iter(lambda: archive.fileobj.read(65536), b''):
                if any(chunk): fail('Unexpected trailing data after the tar archive.')
        for chunk in iter(lambda: decoded.read(65536), b''):
            if any(chunk): fail('Unexpected trailing data after the tar archive.')
        statuses = [p.wait(timeout=config.timeout) for p in processes]
        if flags['timed_out'] or any(statuses) or manifest is None or seen != {'manifest.json', *manifest['files']}:
            fail('Archive authentication, decompression or completeness check failed.')
        for name in manifest['directories']:
            directory = stage.joinpath(*PurePosixPath(name).parts)
            directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        # Never reinstate old bearer sessions, including when the archive lacks these files.
        state = stage / 'gateway-state'; state.mkdir(mode=0o700, exist_ok=True)
        shutil.rmtree(state / 'account-status', ignore_errors=True)
        (state / 'account-status').mkdir(mode=0o700)
        atomic_json(state / 'sessions.json', {'version': 1, 'sessions': []})
        atomic_json(state / 'handoffs.json', {'version': 1, 'handoffs': []})
        rotated = rotate_account_authorities(stage)
        atomic_json(stage / 'RESTORE_REPORT.json', {'version': 1, 'release': manifest['release'], 'files': len(manifest['files']), 'sessionsRevoked': True, 'accountAuthoritiesRotated': rotated, 'productionActivated': False})
        os.rename(stage, target)
        return {'files': len(manifest['files']), 'sessionsRevoked': True, 'accountAuthoritiesRotated': rotated, 'productionActivated': False}
    except (OSError, EOFError, ValueError, tarfile.TarError, subprocess.TimeoutExpired):
        fail('Restore failed; no target was published.')
    finally:
        timer.cancel(); terminate()
        for process in processes:
            with contextlib.suppress(subprocess.TimeoutExpired): process.wait(timeout=5)
            if process.stdout: process.stdout.close()
        if stage.exists(): shutil.rmtree(stage)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation', choices=('backup', 'restore', 'recover', 'dry-run'))
    parser.add_argument('--config', type=Path, required=True)
    parser.add_argument('--archive', type=Path)
    parser.add_argument('--target', type=Path)
    args = parser.parse_args(argv)
    try:
        config = Config.load(args.config, restoring=args.operation == 'restore')
        if args.operation == 'restore':
            if not args.archive or not args.target: fail('Restore requires --archive and a new --target.')
            result = restore(config, args.archive, args.target)
        else:
            if args.archive or args.target: fail('Archive and target arguments apply only to isolated restore.')
            controller = SystemController(config)
            result = {'backup': backup, 'recover': recover, 'dry-run': dry_run}[args.operation](config, controller)
        print(json.dumps(result, separators=(',', ':')))
        return 0
    except (BackupError, OSError, ValueError, subprocess.SubprocessError) as error:
        # Never include paths, filenames, course contents, subprocess output or keys.
        message = str(error) if isinstance(error, BackupError) else 'Backup administration failed; inspect the private state locally.'
        print(message, file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
