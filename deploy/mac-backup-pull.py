#!/usr/bin/env python3
"""Optional Mac-initiated ciphertext copies. No decryption or activation."""
from __future__ import annotations

import argparse
import contextlib
import dataclasses
import datetime as dt
import fcntl
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import plistlib
import re
import shlex
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import threading
import time
import uuid

ARCHIVE = re.compile(r'learnharness-(\d{8}T\d{6}Z)-[a-f0-9]{32}\.tar\.zst\.gpg\Z')
META_FIELDS = {'version', 'archive', 'created', 'sha256', 'bytes', 'release'}
CONFIG_FIELDS = {'version', 'remoteDirectory', 'remoteReadMode', 'destination', 'keepDaily', 'keepWeekly', 'maxBytes', 'minFreeBytes', 'timeoutSeconds'}
STATUS_NAME = '.env.mac-backup-pull-status.json'
LOCK_NAME = '.env.mac-backup-pull.lock'
INFLIGHT_NAME = '.env.mac-backup-pull-inflight.json'
MAX_LIST_BYTES = 4 * 1024 * 1024
MAX_ARCHIVES = 10000
LABEL = 'fr.mimtech.learnharness.backup-pull'
REASONS = {'OK', 'REMOTE_EMPTY', 'INVALID_REMOTE_METADATA', 'REMOTE_SIZE_EXCEEDED', 'REMOTE_UNAVAILABLE', 'CHECKSUM_MISMATCH', 'LOCAL_CONFLICT', 'NO_OVERWRITE', 'LOCAL_QUOTA', 'LOCAL_FREE_SPACE', 'SYNC_TIMEOUT', 'LOCAL_OR_METADATA_FAILURE', 'UNSAFE_LOCAL_FILE', 'LOCAL_METADATA_TOO_LARGE', 'NOT_CIPHERTEXT', 'LOCAL_STATUS_INVALID', 'INVALID_CONFIG', 'INTERRUPTED', 'UNSAFE_DRAFT'}


class PullError(Exception):
    """Only fixed reason codes are exposed; never remote diagnostics."""
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def require(value, code='INVALID_CONFIG'):
    if not value:
        raise PullError(code)


def local_path(value):
    require(isinstance(value, (str, Path)))
    path = Path(value)
    require(path.is_absolute() and '..' not in path.parts)
    # Callers must use the canonical path, including /private/tmp on macOS.
    require(path == path.resolve(strict=False), 'UNSAFE_LOCAL_PATH')
    for parent in (path, *path.parents):
        require(not parent.is_symlink(), 'UNSAFE_LOCAL_PATH')
    return path


def private_file(path, max_bytes=None):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and stat.S_IMODE(info.st_mode) == 0o600 and info.st_uid == os.geteuid(), 'UNSAFE_LOCAL_FILE')
    if max_bytes is not None:
        require(info.st_size <= max_bytes, 'LOCAL_METADATA_TOO_LARGE')
    return info


def private_config_name(path):
    return path.name.startswith('.env.') and not path.name.endswith('.example')


def remote_directory(value):
    require(isinstance(value, str) and 0 < len(value) <= 4096)
    require(not any(ord(c) < 32 or ord(c) == 127 for c in value))
    path = PurePosixPath(value)
    require(path.is_absolute() and str(path) == value and '..' not in path.parts and value != '/')
    root = PurePosixPath('/var/www/learnharness')
    require(not (path == root or path in root.parents))
    for name in ('profile', 'profiles', 'accounts', 'gateway-state', 'private', 'deploy', 'releases', 'public', '.next'):
        protected = root / name
        require(not (path == protected or protected in path.parents or path in protected.parents))
    return value


@dataclasses.dataclass(frozen=True)
class Config:
    remote_directory: str
    remote_read_mode: str
    destination: Path
    keep_daily: int
    keep_weekly: int
    max_bytes: int
    min_free_bytes: int
    timeout: int

    @classmethod
    def parse(cls, value):
        require(isinstance(value, dict) and set(value) == CONFIG_FIELDS and type(value['version']) is int and value['version'] == 1)
        remote = remote_directory(value['remoteDirectory'])
        require(value['remoteReadMode'] in ('user', 'sudo'))
        destination = local_path(value['destination'])
        info = destination.stat()
        require(destination.is_dir() and info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o700, 'UNSAFE_DESTINATION')
        for key in ('keepDaily', 'keepWeekly', 'maxBytes', 'minFreeBytes', 'timeoutSeconds'):
            require(type(value[key]) is int and value[key] >= 0)
        require(1 <= value['keepDaily'] + value['keepWeekly'] <= MAX_ARCHIVES)
        require(value['maxBytes'] >= 1024 and 1 <= value['timeoutSeconds'] <= 600)
        return cls(remote, value['remoteReadMode'], destination, value['keepDaily'], value['keepWeekly'], value['maxBytes'], value['minFreeBytes'], value['timeoutSeconds'])

    @classmethod
    def load(cls, file):
        path = local_path(file)
        require(private_config_name(path), 'PRIVATE_CONFIG_NAME_REQUIRED')
        private_file(path, 16384)
        with path.open() as source:
            return cls.parse(json.load(source))

    def value(self):
        return dict(version=1, remoteDirectory=self.remote_directory, remoteReadMode=self.remote_read_mode, destination=str(self.destination), keepDaily=self.keep_daily, keepWeekly=self.keep_weekly, maxBytes=self.max_bytes, minFreeBytes=self.min_free_bytes, timeoutSeconds=self.timeout)


def archive_name(value):
    require(isinstance(value, str), 'INVALID_REMOTE_METADATA')
    match = ARCHIVE.fullmatch(value)
    require(match is not None, 'INVALID_REMOTE_METADATA')
    try:
        dt.datetime.strptime(match.group(1), '%Y%m%dT%H%M%SZ')
    except ValueError:
        raise PullError('INVALID_REMOTE_METADATA') from None
    return value


def metadata(value):
    require(isinstance(value, dict) and set(value) == META_FIELDS, 'INVALID_REMOTE_METADATA')
    require(type(value['version']) is int and value['version'] == 1, 'INVALID_REMOTE_METADATA')
    archive_name(value['archive'])
    require(type(value['bytes']) is int and value['bytes'] > 0, 'INVALID_REMOTE_METADATA')
    require(isinstance(value['sha256'], str) and re.fullmatch('[a-f0-9]{64}', value['sha256']), 'INVALID_REMOTE_METADATA')
    require(isinstance(value['release'], str) and re.fullmatch('[A-Za-z0-9._-]{1,100}', value['release']), 'INVALID_REMOTE_METADATA')
    require(isinstance(value['created'], str) and len(value['created']) <= 64, 'INVALID_REMOTE_METADATA')
    try:
        created = dt.datetime.fromisoformat(value['created'])
    except ValueError:
        raise PullError('INVALID_REMOTE_METADATA') from None
    require(created.tzinfo is not None, 'INVALID_REMOTE_METADATA')
    return dict(value)


def pgp_prefix(value):
    # Engine output starts with an OpenPGP public-key encrypted session packet.
    # Cryptographic authentication still belongs to the later GPG restore.
    if not value:
        return False
    first = value[0]
    return bool(first & 128) and ((first & 63) if first & 64 else ((first >> 2) & 15)) == 1


def digest(path):
    result = hashlib.sha256()
    with path.open('rb') as source:
        require(pgp_prefix(source.read(1)), 'NOT_CIPHERTEXT')
        source.seek(0)
        for block in iter(lambda: source.read(1024 * 1024), b''):
            result.update(block)
    return result.hexdigest()


# Only this literal program runs remotely. No caller-selected Python or command.
REMOTE_PROGRAM = r'''
import datetime as d,hashlib,json,os,pathlib,re,stat,sys
def need(x):
 if not x: raise ValueError()
def regular(fd):
 s=os.fstat(fd);need(stat.S_ISREG(s.st_mode) and s.st_nlink==1 and not s.st_mode&0o077);return s
def prefix(b):
 if not b:return False
 f=b[0];return bool(f&128) and ((f&63) if f&64 else ((f>>2)&15))==1
def meta(v,name):
 need(isinstance(v,dict) and set(v)=={'version','archive','created','sha256','bytes','release'})
 need(type(v['version']) is int and v['version']==1 and v['archive']==name)
 need(type(v['bytes']) is int and v['bytes']>0 and isinstance(v['sha256'],str) and re.fullmatch('[a-f0-9]{64}',v['sha256']))
 need(isinstance(v['release'],str) and re.fullmatch('[A-Za-z0-9._-]{1,100}',v['release']))
 need(isinstance(v['created'],str) and len(v['created'])<=64 and d.datetime.fromisoformat(v['created']).tzinfo is not None)
 return v
def opened(name):
 fd=os.open(name,os.O_RDONLY|os.O_NOFOLLOW,dir_fd=directory);s=regular(fd);return fd,s
try:
 op,base,name=sys.argv[1:];p=pathlib.PurePosixPath(base)
 need(op in ('list','read') and p.is_absolute() and str(p)==base and '..' not in p.parts and base!='/')
 root=pathlib.PurePosixPath('/var/www/learnharness')
 need(p!=root and p not in root.parents)
 for n in ('profile','profiles','accounts','gateway-state','private','deploy','releases','public','.next'):
  q=root/n;need(p!=q and q not in p.parents and p not in q.parents)
 for c in (pathlib.Path(base),*pathlib.Path(base).parents):need(not c.is_symlink())
 directory=os.open(base,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW);s=os.fstat(directory);need(not s.st_mode&0o077)
 pattern=re.compile(r'learnharness-(\d{8}T\d{6}Z)-[a-f0-9]{32}\.tar\.zst\.gpg\Z')
 def valid(n):
  m=pattern.fullmatch(n);need(m is not None);d.datetime.strptime(m.group(1),'%Y%m%dT%H%M%SZ');return n
 if op=='list':
  need(name=='-');items=[]
  for entry in sorted(os.listdir(directory)):
   if not entry.endswith('.json') or not pattern.fullmatch(entry[:-5]):continue
   n=valid(entry[:-5]);fd,s=opened(entry);need(s.st_size<=16384)
   with os.fdopen(fd,'rb') as f:v=meta(json.load(f),n)
   fd,s=opened(n)
   with os.fdopen(fd,'rb') as f:need(s.st_size==v['bytes'] and prefix(f.read(1)))
   items.append(v);need(len(items)<=10000)
  out=json.dumps(items,separators=(',',':')).encode();need(len(out)<=4194304);sys.stdout.buffer.write(out)
 else:
  valid(name);fd,s=opened(name);need(s.st_size>0)
  with os.fdopen(fd,'rb') as f:
   first=f.read(65536);need(prefix(first));sys.stdout.buffer.write(first)
   while True:
    block=f.read(65536)
    if not block:break
    sys.stdout.buffer.write(block)
except Exception:
 sys.exit(1)
'''


class SSHTransport:
    def __init__(self, config, popen=subprocess.Popen):
        self.config, self.popen = config, popen

    def argv(self, operation, name='-'):
        require(operation in ('list', 'read'), 'INVALID_REMOTE_REQUEST')
        if operation == 'read':
            archive_name(name)
        else:
            require(name == '-', 'INVALID_REMOTE_REQUEST')
        command = (['sudo', '-n'] if self.config.remote_read_mode == 'sudo' else []) + ['/usr/bin/python3', '-I', '-c', REMOTE_PROGRAM, operation, self.config.remote_directory, name]
        return ['/usr/bin/ssh', '-p', '31292', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=' + str(min(self.config.timeout, 30)), '-T', 'mmr@163.172.111.35', shlex.join(command)]

    def _stream(self, operation, name, sink, limit, timeout):
        process = None
        expired = threading.Event()
        def kill():
            expired.set()
            if process is not None:
                with contextlib.suppress(ProcessLookupError): process.kill()
        try:
            process = self.popen(self.argv(operation, name), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            timer = threading.Timer(timeout, kill); timer.daemon = True; timer.start()
            try:
                total = 0
                for block in iter(lambda: process.stdout.read(65536), b''):
                    total += len(block)
                    require(total <= limit, 'REMOTE_SIZE_EXCEEDED')
                    sink(block)
                code = process.wait(timeout=max(1, timeout))
                require(not expired.is_set() and code == 0, 'REMOTE_UNAVAILABLE')
                return total
            finally:
                timer.cancel()
        except (OSError, subprocess.SubprocessError):
            raise PullError('REMOTE_UNAVAILABLE') from None
        finally:
            if process is not None:
                with contextlib.suppress(ProcessLookupError): process.kill()
                with contextlib.suppress(subprocess.TimeoutExpired): process.wait(timeout=5)
                if process.stdout: process.stdout.close()

    def list(self, timeout):
        chunks = []
        self._stream('list', '-', chunks.append, MAX_LIST_BYTES, timeout)
        try:
            return json.loads(b''.join(chunks))
        except (ValueError, UnicodeError):
            raise PullError('INVALID_REMOTE_METADATA') from None

    def download(self, name, output, size, timeout):
        return self._stream('read', name, output.write, size, timeout)


def fsync_directory(path):
    descriptor = os.open(path, os.O_RDONLY)
    try: os.fsync(descriptor)
    finally: os.close(descriptor)


def new_private_file(path, content):
    require(not path.exists() and not path.is_symlink(), 'NO_OVERWRITE')
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(descriptor, 'wb') as output:
            os.fchmod(output.fileno(), 0o600); output.write(content); output.flush(); os.fsync(output.fileno())
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    fsync_directory(path.parent)


def atomic_private_json(path, value):
    descriptor, name = tempfile.mkstemp(prefix='.env.mac-backup-journal-', dir=path.parent)
    try:
        with os.fdopen(descriptor, 'w') as output:
            os.fchmod(output.fileno(), 0o600); json.dump(value, output, separators=(',', ':')); output.write('\n'); output.flush(); os.fsync(output.fileno())
        os.replace(name, path); fsync_directory(path.parent)
    finally:
        with contextlib.suppress(FileNotFoundError): os.unlink(name)


def recover_draft(config):
    """The held flock proves the previous client no longer owns this operation."""
    path = config.destination / INFLIGHT_NAME
    if not path.exists() and not path.is_symlink(): return False
    private_file(path, 4096)
    with path.open() as source: value = json.load(source)
    require(isinstance(value, dict) and set(value) == {'version', 'draft', 'dev', 'ino', 'archive'} and type(value['version']) is int and value['version'] == 1, 'UNSAFE_DRAFT')
    require(isinstance(value['draft'], str) and re.fullmatch(r'\.env\.mac-backup-part-[a-f0-9]{32}\.part', value['draft']), 'UNSAFE_DRAFT')
    archive_name(value['archive'])
    require(all(type(value[key]) is int and value[key] >= 0 for key in ('dev', 'ino')), 'UNSAFE_DRAFT')
    draft = config.destination / value['draft']
    if draft.exists() or draft.is_symlink():
        info = draft.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o600 and (info.st_dev, info.st_ino) == (value['dev'], value['ino']), 'UNSAFE_DRAFT')
        if info.st_nlink == 2:
            # Crash between exclusive link publication and removing its draft.
            published = config.destination / value['archive']
            published_info = published.lstat()
            require(stat.S_ISREG(published_info.st_mode) and (published_info.st_dev, published_info.st_ino) == (info.st_dev, info.st_ino), 'UNSAFE_DRAFT')
        else:
            require(info.st_nlink == 1, 'UNSAFE_DRAFT')
        draft.unlink()
    path.unlink(); fsync_directory(config.destination)
    return True


@contextlib.contextmanager
def bounded_sync(seconds):
    previous = {sig: signal.getsignal(sig) for sig in (signal.SIGALRM, signal.SIGTERM, signal.SIGINT)}
    def interrupted(number, _frame):
        raise PullError('SYNC_TIMEOUT' if number == signal.SIGALRM else 'INTERRUPTED')
    for sig in previous: signal.signal(sig, interrupted)
    old_alarm = signal.setitimer(signal.ITIMER_REAL, seconds); start = time.monotonic()
    try: yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        for sig, handler in previous.items(): signal.signal(sig, handler)
        if old_alarm[0]: signal.setitimer(signal.ITIMER_REAL, max(.001, old_alarm[0] - (time.monotonic() - start)), old_alarm[1])


def local_pairs(config):
    pairs = {}
    for item in config.destination.iterdir():
        private_file(item)
        if not item.name.endswith('.json') or not ARCHIVE.fullmatch(item.name[:-5]):
            continue
        private_file(item, 16384)
        with item.open() as source: value = metadata(json.load(source))
        require(value['archive'] == item.name[:-5], 'LOCAL_CONFLICT')
        archive = config.destination / value['archive']
        info = private_file(archive)
        require(info.st_size == value['bytes'] and digest(archive) == value['sha256'], 'LOCAL_CONFLICT')
        pairs[value['archive']] = value
    return pairs


def used_bytes(config):
    return sum(private_file(item).st_size for item in config.destination.iterdir())


def storage_check(config, additional):
    require(used_bytes(config) + additional <= config.max_bytes, 'LOCAL_QUOTA')
    require(shutil.disk_usage(config.destination).free - additional >= config.min_free_bytes, 'LOCAL_FREE_SPACE')


def read_status(config):
    path = config.destination / STATUS_NAME
    if not path.exists(): return {'lastSuccessAt': None}
    private_file(path, 4096)
    with path.open() as source: value = json.load(source)
    require(isinstance(value, dict) and set(value) == {'version', 'lastAttemptAt', 'lastSuccessAt', 'outcome', 'reasonCode', 'copied', 'existing', 'pruned'}, 'LOCAL_STATUS_INVALID')
    require(type(value['version']) is int and value['version'] == 1 and value['outcome'] in ('success', 'empty', 'failed') and value['reasonCode'] in REASONS, 'LOCAL_STATUS_INVALID')
    for name in ('copied', 'existing', 'pruned'):
        require(type(value[name]) is int and 0 <= value[name] <= MAX_ARCHIVES, 'LOCAL_STATUS_INVALID')
    for name in ('lastAttemptAt', 'lastSuccessAt'):
        timestamp = value[name]
        if timestamp is None and name == 'lastSuccessAt': continue
        require(isinstance(timestamp, str) and len(timestamp) <= 64, 'LOCAL_STATUS_INVALID')
        try: parsed = dt.datetime.fromisoformat(timestamp)
        except ValueError: raise PullError('LOCAL_STATUS_INVALID') from None
        require(parsed.tzinfo is not None, 'LOCAL_STATUS_INVALID')
        value[name] = parsed.isoformat()
    return value


def write_status(config, outcome, reason, counts):
    previous = read_status(config)
    now = dt.datetime.now(dt.timezone.utc).isoformat()
    value = dict(version=1, lastAttemptAt=now, lastSuccessAt=now if outcome == 'success' else previous.get('lastSuccessAt'), outcome=outcome, reasonCode=reason, **counts)
    descriptor, name = tempfile.mkstemp(prefix='.env.mac-backup-status-', dir=config.destination)
    try:
        with os.fdopen(descriptor, 'w') as output:
            os.fchmod(output.fileno(), 0o600); json.dump(value, output, separators=(',', ':')); output.write('\n'); output.flush(); os.fsync(output.fileno())
        os.replace(name, config.destination / STATUS_NAME); fsync_directory(config.destination)
    finally:
        with contextlib.suppress(FileNotFoundError): os.unlink(name)
    return value


def retained_names(config, pairs):
    entries = sorted(((dt.datetime.fromisoformat(value['created']).astimezone(dt.timezone.utc), name) for name, value in pairs.items()), reverse=True)
    retained, days, weeks = set(), set(), set()
    for created, name in entries:
        day, week = created.date(), created.isocalendar()[:2]
        if day not in days and len(days) < config.keep_daily: retained.add(name); days.add(day)
        if week not in weeks and len(weeks) < config.keep_weekly: retained.add(name); weeks.add(week)
    if entries: retained.add(entries[0][1])
    return retained


def prune(config):
    pairs = local_pairs(config)
    retained = retained_names(config, pairs)
    removed = 0
    for name in pairs:
        if name not in retained:
            (config.destination / (name + '.json')).unlink()
            (config.destination / name).unlink(); removed += 1
    return removed


@contextlib.contextmanager
def pull_lock(config):
    path = config.destination / LOCK_NAME
    if path.exists(): private_file(path)
    descriptor = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        os.fchmod(descriptor, 0o600)
        try: fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError: raise PullError('ALREADY_RUNNING') from None
        yield
    finally: os.close(descriptor)


def sync(config, transport=None):
    with bounded_sync(config.timeout):
        return _sync(config, transport)


def _sync(config, transport=None):
    transport = transport or SSHTransport(config)
    counts = dict(copied=0, existing=0, pruned=0)
    with pull_lock(config):
        try:
            recover_draft(config)
            local = local_pairs(config)
            storage_check(config, 4096)
            deadline = time.monotonic() + config.timeout
            def remaining():
                left = deadline - time.monotonic()
                require(left > 0, 'SYNC_TIMEOUT')
                return left
            listing = transport.list(remaining())
            require(isinstance(listing, list) and len(listing) <= MAX_ARCHIVES, 'INVALID_REMOTE_METADATA')
            records = [metadata(value) for value in listing]
            require(len({value['archive'] for value in records}) == len(records), 'INVALID_REMOTE_METADATA')
            if not records:
                return write_status(config, 'empty', 'REMOTE_EMPTY', counts)
            combined = dict(local)
            for value in records:
                name = value['archive']
                if name in local: require(local[name] == value, 'LOCAL_CONFLICT')
                combined[name] = value
            selected = retained_names(config, combined)
            # Retention is local policy: do not download old remote archives only
            # to delete and redownload them on every run.
            candidates = [value for value in records if value['archive'] in selected]
            for value in sorted(candidates, key=lambda item: (dt.datetime.fromisoformat(item['created']).astimezone(dt.timezone.utc), item['archive']), reverse=True):
                target = config.destination / value['archive']
                sidecar = config.destination / (value['archive'] + '.json')
                encoded = (json.dumps(value, separators=(',', ':')) + '\n').encode()
                if target.exists() or target.is_symlink():
                    info = private_file(target)
                    require(info.st_size == value['bytes'] and digest(target) == value['sha256'], 'LOCAL_CONFLICT')
                    if sidecar.exists():
                        private_file(sidecar, 16384)
                        with sidecar.open() as source: require(metadata(json.load(source)) == value, 'LOCAL_CONFLICT')
                    else:
                        storage_check(config, len(encoded) + 4096); new_private_file(sidecar, encoded)
                    counts['existing'] += 1
                    continue
                require(not sidecar.exists() and not sidecar.is_symlink(), 'LOCAL_CONFLICT')
                storage_check(config, value['bytes'] + len(encoded) + 4096)
                draft = config.destination / ('.env.mac-backup-part-' + uuid.uuid4().hex + '.part')
                descriptor = os.open(draft, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
                info = os.fstat(descriptor)
                try:
                    atomic_private_json(config.destination / INFLIGHT_NAME, {'version': 1, 'draft': draft.name, 'dev': info.st_dev, 'ino': info.st_ino, 'archive': value['archive']})
                    with os.fdopen(descriptor, 'wb') as output:
                        os.fchmod(output.fileno(), 0o600)
                        received = transport.download(value['archive'], output, value['bytes'], remaining())
                        output.flush(); os.fsync(output.fileno())
                    require(received == value['bytes'] and draft.stat().st_size == value['bytes'], 'CHECKSUM_MISMATCH')
                    require(digest(draft) == value['sha256'], 'CHECKSUM_MISMATCH')
                    # link+unlink publishes exclusively; rename could overwrite a race.
                    try: os.link(draft, target, follow_symlinks=False)
                    except FileExistsError: raise PullError('NO_OVERWRITE') from None
                    draft.unlink(); fsync_directory(config.destination)
                    new_private_file(sidecar, encoded); counts['copied'] += 1
                finally:
                    with contextlib.suppress(OSError): os.close(descriptor)
                    if (config.destination / INFLIGHT_NAME).exists():
                        recover_draft(config)
                    elif draft.exists():
                        current = draft.lstat()
                        if stat.S_ISREG(current.st_mode) and (current.st_dev, current.st_ino) == (info.st_dev, info.st_ino): draft.unlink()
            remaining()
            counts['pruned'] = prune(config)
            return write_status(config, 'success', 'OK', counts)
        except PullError as error:
            with contextlib.suppress(Exception): write_status(config, 'failed', error.code, counts)
            raise
        except (OSError, ValueError, TypeError):
            with contextlib.suppress(Exception): write_status(config, 'failed', 'LOCAL_OR_METADATA_FAILURE', counts)
            raise PullError('LOCAL_OR_METADATA_FAILURE') from None


def status(config):
    pairs = local_pairs(config)
    value = read_status(config)
    return {'archives': len(pairs), 'ciphertextBytes': sum(v['bytes'] for v in pairs.values()), 'lastSuccessAt': value.get('lastSuccessAt'), 'outcome': value.get('outcome', 'never'), 'reasonCode': value.get('reasonCode', 'NOT_RUN')}


def dry_run(config):
    result = status(config)
    storage_check(config, 4096)
    return {**result, 'dryRun': True, 'networkAccess': False, 'activation': False}


def render_config(value, output, dry=False):
    config = Config.parse(value)
    path = local_path(output)
    require(private_config_name(path) and path.parent.is_dir(), 'PRIVATE_CONFIG_NAME_REQUIRED')
    require(not path.exists() and not path.is_symlink(), 'NO_OVERWRITE')
    if not dry: new_private_file(path, (json.dumps(config.value(), separators=(',', ':')) + '\n').encode())
    return {'prepared': not dry, 'dryRun': dry, 'activation': False}


def check_python(executable, runner=subprocess.run):
    probe = "import dataclasses,fcntl,json,os,pathlib,plistlib,signal,sys; print(json.dumps({'protocol':1,'version':list(sys.version_info[:2]),'capable':hasattr(os,'O_NOFOLLOW') and hasattr(signal,'setitimer')}))"
    try:
        result = runner([str(executable), '-I', '-c', probe], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=10, check=False)
        require(result.returncode == 0 and len(result.stdout) <= 4096, 'INVALID_PYTHON')
        value = json.loads(result.stdout)
        require(isinstance(value, dict) and set(value) == {'protocol', 'version', 'capable'} and type(value['protocol']) is int and value['protocol'] == 1 and value['capable'] is True, 'INVALID_PYTHON')
        version = value['version']
        require(isinstance(version, list) and len(version) == 2 and all(type(number) is int for number in version) and version >= [3, 9], 'INVALID_PYTHON')
    except (OSError, ValueError, subprocess.SubprocessError):
        raise PullError('INVALID_PYTHON') from None


def render_agent(config_file, output, python_executable, interval, dry=False, interpreter_validator=check_python):
    config_path = local_path(config_file); config = Config.load(config_path)
    target = local_path(output)
    home = Path.home().resolve()
    for installed in (home / 'Library/LaunchAgents', Path('/Library/LaunchAgents'), Path('/Library/LaunchDaemons'), Path('/System/Library/LaunchAgents'), Path('/System/Library/LaunchDaemons')):
        require(not (target == installed.resolve(strict=False) or installed.resolve(strict=False) in target.parents), 'STAGING_ONLY')
    require(not target.exists() and not target.is_symlink() and target.parent.is_dir(), 'NO_OVERWRITE')
    executable = local_path(python_executable)
    require(executable.is_file() and os.access(executable, os.X_OK), 'INVALID_PYTHON')
    interpreter_validator(executable)
    require(type(interval) is int and 1 <= interval <= 604800, 'INVALID_INTERVAL')
    script = Path(__file__).resolve()
    for name in ('.env.mac-backup-pull.log', '.env.mac-backup-pull-error.log'):
        log = config.destination / name
        if log.exists() or log.is_symlink(): private_file(log)
    value = {'Label': LABEL, 'ProgramArguments': [str(executable), str(script), 'sync', '--config', str(config_path)], 'RunAtLoad': True, 'StartInterval': interval, 'Umask': 0o077, 'StandardOutPath': str(config.destination / '.env.mac-backup-pull.log'), 'StandardErrorPath': str(config.destination / '.env.mac-backup-pull-error.log')}
    if not dry: new_private_file(target, plistlib.dumps(value, fmt=plistlib.FMT_XML, sort_keys=True))
    return {'prepared': not dry, 'dryRun': dry, 'activation': False, 'intervalSeconds': interval}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='operation', required=True)
    for operation in ('sync', 'status', 'dry-run'):
        command = sub.add_parser(operation); command.add_argument('--config', type=Path, required=True)
    render = sub.add_parser('render-config')
    render.add_argument('--remote-directory', required=True); render.add_argument('--remote-read-mode', choices=('user', 'sudo'), required=True)
    render.add_argument('--destination', required=True); render.add_argument('--keep-daily', type=int, required=True); render.add_argument('--keep-weekly', type=int, required=True)
    render.add_argument('--max-bytes', type=int, required=True); render.add_argument('--min-free-bytes', type=int, required=True); render.add_argument('--timeout-seconds', type=int, required=True)
    render.add_argument('--output', type=Path, required=True); render.add_argument('--dry-run', action='store_true')
    agent = sub.add_parser('render-agent'); agent.add_argument('--config', type=Path, required=True); agent.add_argument('--output', type=Path, required=True)
    agent.add_argument('--python', type=Path, required=True); agent.add_argument('--interval-seconds', type=int, required=True); agent.add_argument('--dry-run', action='store_true')
    args = parser.parse_args(argv)
    try:
        require(sys.platform == 'darwin', 'MAC_ONLY')
        if args.operation == 'render-config':
            value = dict(version=1, remoteDirectory=args.remote_directory, remoteReadMode=args.remote_read_mode, destination=args.destination, keepDaily=args.keep_daily, keepWeekly=args.keep_weekly, maxBytes=args.max_bytes, minFreeBytes=args.min_free_bytes, timeoutSeconds=args.timeout_seconds)
            result = render_config(value, args.output, args.dry_run)
        elif args.operation == 'render-agent':
            result = render_agent(args.config, args.output, args.python, args.interval_seconds, args.dry_run)
        else:
            config = Config.load(args.config)
            result = {'sync': sync, 'status': status, 'dry-run': dry_run}[args.operation](config)
        print(json.dumps(result, separators=(',', ':')))
        return 0
    except (PullError, OSError, ValueError, TypeError) as error:
        code = error.code if isinstance(error, PullError) else 'LOCAL_OR_METADATA_FAILURE'
        print(json.dumps({'outcome': 'failed', 'reasonCode': code}, separators=(',', ':')))
        return 1


if __name__ == '__main__':
    sys.exit(main())
