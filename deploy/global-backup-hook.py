#!/usr/bin/env python3
"""Inactive LearnHarness adapter for the existing GLOBAL backup staging.

No encryption, compression, retention, transport, timer or live restoration.
Only the pure operational primitives from backup.py are used, never its GPG API.
"""
from __future__ import annotations

import argparse
import contextlib
import dataclasses
import datetime as dt
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import sys
import tarfile
import tempfile
import uuid

sys.dont_write_bytecode = True  # Even global dry-run must not create __pycache__.

_SPEC = importlib.util.spec_from_file_location('lh_global_ops_primitives', Path(__file__).with_name('backup.py'))
ops = importlib.util.module_from_spec(_SPEC)
sys.modules[_SPEC.name] = ops
_SPEC.loader.exec_module(ops)

ROOT = Path('/var/www/learnharness')
STAGING_PARENT = Path('/var/backups/server-backup')
MANIFEST_LIMIT = 64 * 1024 ** 2
ENTRY_LIMIT = 100000
TIMEOUT = 600
UNITS = ('learnharness-runtime@.service', 'learnharness-network-guard.service', 'learnharness-gateway.service')
COVERED_ROOTS = {'profile', 'profiles', 'accounts', 'gateway-state', 'private', 'deploy', 'current-release.txt', 'releases', 'bootstrap', 'toolchain', 'acme'}
ROOT_LOCKS = {'.certificate-provision.lock', '.network-guard.lock', '.deployment.lock', '.release-update.lock'}
FULL_COMMIT = re.compile(r'(?:[a-f0-9]{40}|[a-f0-9]{64})\Z')
RELEASE = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,119}\Z')
SHA256 = re.compile(r'[a-f0-9]{64}\Z')


def require(value, message):
    if not value: raise ops.BackupError(message)


@dataclasses.dataclass(frozen=True)
class Settings:
    root: Path
    staging: Path | None
    timeout: int = TIMEOUT
    @property
    def destination(self): return self.staging

    @classmethod
    def create(cls, root=ROOT, staging=None, *, fixture=False):
        root = Path(root)
        ops.no_symlink_components(root)
        require(fixture or root == ROOT, 'The production root is fixed.')
        require(root.is_dir() and not root.stat().st_mode & 0o022, 'The deployment root is unavailable or writable by other users.')
        if staging is not None:
            staging = Path(staging)
            ops.no_symlink_components(staging)
            info = staging.stat()
            require(stat.S_ISDIR(info.st_mode) and not info.st_mode & 0o077, 'Global staging must be a private regular directory.')
            require(fixture or staging.parent == STAGING_PARENT and re.fullmatch(r'staging\.[A-Za-z0-9_-]+', staging.name), 'The staging directory is outside the existing global backup contract.')
            require(not ops.inside(staging, root) and not ops.inside(root, staging), 'Global staging cannot overlap live data.')
        return cls(root, staging)


def journal_path(settings): return settings.root / 'private/global-backup-pause.json'


def identity(info):
    return {'dev': info.st_dev, 'ino': info.st_ino, 'ctimeNs': info.st_ctime_ns,
            'size': info.st_size, 'mode': stat.S_IMODE(info.st_mode)}


class RegistryLock:
    """O_EXCL shared with account CLI; retained while our pause journal exists."""
    def __init__(self, settings, *, adopted=None):
        self.settings, self.path = settings, settings.root / 'accounts/users.json.lock'
        ops.no_symlink_components(self.path.parent)
        try:
            flags = os.O_RDWR | os.O_NOFOLLOW | (os.O_CREAT | os.O_EXCL if adopted is None else 0)
            self.fd = os.open(self.path, flags, 0o600)
        except OSError: raise ops.BackupError('The users registry is locked or its recorded lock is unavailable.') from None
        self.info = os.fstat(self.fd)
        try:
            require(stat.S_ISREG(self.info.st_mode) and self.info.st_nlink == 1, 'The registry lock is not regular and unlinked.')
            if adopted is not None: require(identity(self.info) == adopted, 'The registry lock belongs to another operation.')
        except BaseException:
            os.close(self.fd); raise
    def __enter__(self): return self
    def __exit__(self, *_):
        os.close(self.fd)
        current = self.path.lstat()
        require(identity(current) == identity(self.info), 'The registry lock identity changed.')
        if not journal_path(self.settings).exists(): self.path.unlink()


class Controller(ops.SystemController):
    def external_files(self):
        return [(Path('/etc/systemd/system') / name, 'system/units/' + name) for name in UNITS]
    def inventory(self):
        active, records = super().inventory()
        for record in records:
            data = json.loads(self.command(['docker', 'image', 'inspect', record['imageId']]))[0]
            require(data.get('Id') == record['imageId'], 'A runtime image identity changed.')
            record['revision'] = data.get('Config', {}).get('Labels', {}).get('org.opencontainers.image.revision')
        return active, records


def provenance(settings):
    release_file = settings.root / 'current-release.txt'
    ops.private_regular(release_file, max_size=256)
    release = release_file.read_text().strip()
    require(RELEASE.fullmatch(release), 'The active release marker is invalid.')
    directory = settings.root / 'private/source-exports'
    ops.no_symlink_components(directory)
    require(directory.is_dir() and not directory.stat().st_mode & 0o077, 'The verified source-export provenance is missing.')
    path = directory / (release + '.json')
    try: report = ops.read_json(path)
    except OSError: raise ops.BackupError('Verified provenance for the active release is missing; no service was paused.') from None
    require(isinstance(report, dict) and report.get('version') == 1 and isinstance(report.get('commit'), str) and FULL_COMMIT.fullmatch(report['commit']) and isinstance(report.get('archiveSha256'), str) and SHA256.fullmatch(report['archiveSha256']) and type(report.get('archiveBytes')) is int and report['archiveBytes'] > 0 and report.get('dryRun') is False,
            'The installed source-export report is not a verified published export.')
    return release, report, path


def image_inventory(records, release, report):
    require(isinstance(records, list) and len(records) <= 101, 'The image inventory is invalid.')
    for record in records:
        require(isinstance(record, dict) and ops.valid_unit(record.get('unit', '')) and isinstance(record.get('imageId'), str) and re.fullmatch(r'sha256:[a-f0-9]{64}', record['imageId']), 'A LearnHarness image identity is invalid.')
        prefix = 'learnharness-gateway:' if record['unit'] == ops.GATEWAY_UNIT else 'learnharness-personal:'
        require(isinstance(record.get('image'), str) and record['image'].startswith(prefix) and RELEASE.fullmatch(record['image'][len(prefix):]), 'An image is outside the LearnHarness namespace.')
        revision = record.get('revision')
        require(revision is None or isinstance(revision, str) and FULL_COMMIT.fullmatch(revision), 'An image revision label is invalid.')
        if record['image'] == 'learnharness-personal:' + release:
            require(revision == report['commit'], 'The active app image revision does not match its verified export.')
    return records


def metadata(path, *, digest=False):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode), 'Snapshot sources must contain only regular files and directories.')
    require(not stat.S_ISREG(info.st_mode) or info.st_nlink == 1, 'Hard-linked snapshot files are refused.')
    require(not info.st_mode & 0o7000 and 0 <= info.st_uid <= 2147483647 and 0 <= info.st_gid <= 2147483647, 'Snapshot ownership or mode is unsupported.')
    result = {'type': 'file' if stat.S_ISREG(info.st_mode) else 'directory', 'mode': stat.S_IMODE(info.st_mode),
              'uid': info.st_uid, 'gid': info.st_gid, 'mtimeNs': info.st_mtime_ns}
    if result['type'] == 'file':
        result['size'] = info.st_size
        if digest:
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
            with os.fdopen(fd, 'rb') as stream:
                before = os.fstat(stream.fileno()); checksum = hashlib.sha256()
                require((before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns) == (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns), 'A source changed while being opened.')
                for chunk in iter(lambda: stream.read(1024 * 1024), b''): checksum.update(chunk)
                after = os.fstat(stream.fileno())
                require(identity(before) == identity(after) and before.st_mtime_ns == after.st_mtime_ns, 'A source changed during hashing.')
            result['sha256'] = checksum.hexdigest()
    return result, info


def root_coverage(settings):
    coverage = {}
    for path in sorted(settings.root.iterdir()):
        info = path.lstat()
        require(stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode) and info.st_nlink == 1, 'An ambiguous root entry prevents complete global coverage.')
        if path.name in COVERED_ROOTS:
            role, reason = 'covered', 'Complete application state, operations and conservatively preserved historical sources/toolchain.'
        elif path.name in ROOT_LOCKS:
            require(stat.S_ISREG(info.st_mode), 'An administrative lock has an unexpected type.')
            role, reason = 'transient', 'Administrative synchronization only; never restored as a lock.'
        else:
            raise ops.BackupError('An unclassified root path prevents a complete snapshot; no data is silently omitted.')
        coverage[path.name] = {'role': role, 'reason': reason, 'type': 'directory' if stat.S_ISDIR(info.st_mode) else 'file',
                               'mode': stat.S_IMODE(info.st_mode), 'uid': info.st_uid, 'gid': info.st_gid}
    require({'profile', 'accounts', 'gateway-state', 'private', 'deploy', 'current-release.txt'}.issubset(coverage), 'A required state root is missing.')
    return coverage



def validate_lease_tree(path):
    require(path.is_dir() and not path.is_symlink(), 'The lease root has an unexpected type.')
    for leaf in path.iterdir():
        require(ops.ID.fullmatch(leaf.name) and leaf.name not in {'constructor', 'prototype'} and leaf.is_dir() and not leaf.is_symlink(), 'An unknown lease path cannot be omitted.')
        for file in leaf.iterdir():
            known = file.name == '.env.authority.json' or re.fullmatch(r'\.\.env\.authority\.json\.[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.tmp', file.name)
            require(known, 'An unknown lease file cannot be omitted.')
            ops.private_regular(file, max_size=2048)


def source_inventory(settings, controller, report_file, *, digest=False):
    coverage = root_coverage(settings)
    sources, entries, observed = {}, {}, {}
    def collect(path, name):
        if name in {'accounts/users.json.lock', 'private/global-backup-pause.json'}: return
        if name == 'gateway-state/account-status':
            validate_lease_tree(path); return
        ops.member_name(name)
        require(len(name.encode()) <= 4096, 'A snapshot path exceeds its supported byte length.')
        entry, info = metadata(path, digest=digest)
        sources[name], entries[name], observed[name] = path, entry, info
        require(len(entries) <= ENTRY_LIMIT, 'The complete snapshot has too many entries; nothing is omitted.')
        if entry['type'] == 'directory':
            for child in sorted(path.iterdir()): collect(child, name + '/' + child.name)
    for name in sorted(COVERED_ROOTS):
        path = settings.root / name
        if path.exists(): collect(path, name)
    # The full private tree includes ALL source-export reports and upgrade points,
    # including phase2-profile records not represented by the current live profile.
    require(report_file.relative_to(settings.root).as_posix() in entries, 'The active verified export report is missing from the complete state.')
    external = controller.external_files()
    require(len(external) == len(UNITS) and {name for _, name in external} == {'system/units/' + unit for unit in UNITS}, 'The three installed LearnHarness units are required.')
    for path, name in external:
        for parent, actual in [('system', path.parent.parent), ('system/units', path.parent)]:
            if parent not in entries:
                entry, info = metadata(actual)
                sources[parent], entries[parent], observed[parent] = actual, entry, info
        collect(path, name)
    # Parent directories must be emitted before their children in the tar.
    sources = dict(sorted(sources.items())); entries = dict(sorted(entries.items())); observed = dict(sorted(observed.items()))
    return sources, entries, observed, coverage


def size_estimate(entries):
    # Conservative allowance includes tar headers, GNU long names and both manifests.
    return sum((entry.get('size', 0) + 511) // 512 * 512 + 512 + ((len(name.encode()) + 511) // 512 * 512 + 512 if len(name.encode()) > 100 else 0) for name, entry in entries.items()) + 2 * MANIFEST_LIMIT + 10240


def check_capacity(settings, entries):
    estimate = size_estimate(entries)
    free = shutil.disk_usage(settings.staging).free
    require(free >= estimate, 'Global staging has insufficient space for the complete snapshot; nothing is omitted.')
    return free - MANIFEST_LIMIT


class TarWriter:
    def __init__(self, output, staging, budget): self.output, self.staging, self.budget, self.digest, self.count = output, staging, budget, hashlib.sha256(), 0
    def write(self, data):
        self.count += len(data)
        require(self.count <= self.budget and shutil.disk_usage(self.staging).free >= len(data) + MANIFEST_LIMIT, 'The complete snapshot no longer fits the measured staging budget.')
        self.digest.update(data); return self.output.write(data)
    def flush(self): self.output.flush()



def verify_directories(settings, sources, entries, observed, coverage):
    require(root_coverage(settings) == coverage, 'The deployment roots changed during the coherent snapshot.')
    for name, entry in entries.items():
        if entry['type'] != 'directory': continue
        current = sources[name].lstat(); before = observed[name]
        require(stat.S_ISDIR(current.st_mode) and identity(current) == identity(before) and current.st_mtime_ns == before.st_mtime_ns and (current.st_uid, current.st_gid) == (before.st_uid, before.st_gid), 'A source directory changed during the coherent snapshot.')


def write_tar(path, manifest, sources, observed, budget):
    encoded = json.dumps(manifest, separators=(',', ':'), ensure_ascii=False).encode()
    require(len(encoded) <= MANIFEST_LIMIT, 'The snapshot manifest exceeds its bound.')
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, 'wb') as output:
        writer = TarWriter(output, path.parent, budget)
        with tarfile.open(fileobj=writer, mode='w|', format=tarfile.GNU_FORMAT) as archive:
            header = tarfile.TarInfo('manifest.json'); header.mode = 0o600; header.size = len(encoded)
            archive.addfile(header, io.BytesIO(encoded))
            for name, entry in manifest['entries'].items():
                header = tarfile.TarInfo(name); header.mode = entry['mode']; header.uid = entry['uid']; header.gid = entry['gid']; header.mtime = entry['mtimeNs'] // 1000000000
                if entry['type'] == 'directory':
                    header.type = tarfile.DIRTYPE; archive.addfile(header); continue
                header.size = entry['size']
                fd = os.open(sources[name], os.O_RDONLY | os.O_NOFOLLOW)
                with os.fdopen(fd, 'rb') as source:
                    before = os.fstat(source.fileno()); previous = observed[name]
                    require(identity(before) == identity(previous) and before.st_mtime_ns == previous.st_mtime_ns, 'A source changed before its snapshot read.')
                    hashed = ops.HashReader(source); archive.addfile(header, hashed)
                    require(hashed.digest.hexdigest() == entry['sha256'] and identity(os.fstat(source.fileno())) == identity(before), 'A source changed during its snapshot read.')
        output.flush(); os.fsync(output.fileno())
        return writer.count, writer.digest.hexdigest(), hashlib.sha256(encoded).hexdigest()


def pause_value(settings, units, lock, partial):
    info = partial.stat()
    return {'version': 1, 'root': str(settings.root), 'owner': ops.process_identity(), 'usersLock': identity(lock.info),
            'units': units, 'partial': {'path': str(partial), 'dev': info.st_dev, 'ino': info.st_ino}}


def validate_pause(settings, value, *, fixture=False):
    require(isinstance(value, dict) and set(value) == {'version', 'root', 'owner', 'usersLock', 'units', 'partial'} and value['version'] == 1 and value['root'] == str(settings.root), 'The global pause journal is invalid.')
    # Reuse the already-tested identity/units schema without any cryptographic API.
    ops.validate_journal(settings, {k: value[k] for k in ('version', 'root', 'owner', 'usersLock', 'units')} | {'draft': None})
    partial = value['partial']
    require(isinstance(partial, dict) and set(partial) == {'path', 'dev', 'ino'} and isinstance(partial['path'], str) and all(type(partial[k]) is int and partial[k] >= 0 for k in ('dev', 'ino')), 'The global snapshot identity is invalid.')
    path = Path(partial['path'])
    require(path.is_absolute() and '..' not in path.parts, 'Invalid recorded snapshot path.')
    require(re.fullmatch(r'\.learnharness-[a-f0-9]{32}\.partial', path.name), 'The recorded snapshot path is not owned by this hook.')
    require(fixture or path.parent.parent == STAGING_PARENT and re.fullmatch(r'staging\.[A-Za-z0-9_-]+', path.parent.name), 'The recorded staging path is outside the global contract.')
    require(not ops.inside(path, settings.root), 'A snapshot journal cannot target live state.')
    return value


def discard_partial(value):
    path = Path(value['partial']['path'])
    try: ops.no_symlink_components(path.parent)
    except (ops.BackupError, OSError): return False
    try: info = path.lstat()
    except FileNotFoundError: return True
    if stat.S_ISDIR(info.st_mode) and (info.st_dev, info.st_ino) == (value['partial']['dev'], value['partial']['ino']):
        shutil.rmtree(path); return True
    return False


def snapshot(settings, controller, *, dry_run=False):
    # Global dry-run has exactly zero filesystem or service mutations, even if
    # production provenance/staging have not yet been installed.
    if dry_run: return {'dryRun': True, 'servicesPaused': 0, 'filesCreated': 0}
    require(settings.staging is not None, 'The global staging directory is required.')
    release, report, report_file = provenance(settings)
    final = settings.staging / 'learnharness'
    require(not final.exists() and not final.is_symlink(), 'This global job already contains a LearnHarness snapshot.')
    with ops.bounded_operation(settings.timeout), ops.file_lock(settings.root / '.release-update.lock'), RegistryLock(settings) as lock, ops.file_lock(settings.root / '.deployment.lock'):
        require(not journal_path(settings).exists(), 'An interrupted global pause requires explicit recovery.')
        units, images = controller.inventory(); image_inventory(images, release, report)
        _, entries, _, coverage = source_inventory(settings, controller, report_file)
        check_capacity(settings, entries)  # Before any service pause or draft creation.
        partial = settings.staging / ('.learnharness-' + uuid.uuid4().hex + '.partial')
        partial.mkdir(mode=0o700)
        value = pause_value(settings, units, lock, partial)
        paused, resuming, published = False, False, False
        try:
            ops.atomic_json(journal_path(settings), value); paused = True
            for unit in units: controller.stop(unit)
            sources, entries, observed, coverage = source_inventory(settings, controller, report_file, digest=True)
            budget = check_capacity(settings, entries)  # A source may have grown while stopping.
            stable_release, stable_report, _ = provenance(settings)
            require(stable_release == release and stable_report == report, 'The source provenance changed during the pause.')
            manifest = {'schemaVersion': 1, 'sourceRoot': str(settings.root), 'created': dt.datetime.now(dt.timezone.utc).isoformat(),
                        'release': release, 'sourceCommit': report['commit'], 'images': images, 'coverage': coverage, 'transientExclusions': ['accounts/users.json.lock', 'gateway-state/account-status', 'private/global-backup-pause.json'], 'entries': entries}
            verify_directories(settings, sources, entries, observed, coverage)
            size, digest, manifest_digest = write_tar(partial / 'state.tar', manifest, sources, observed, budget)
            verify_directories(settings, sources, entries, observed, coverage)
            summary = {'schemaVersion': 1, 'release': release, 'sourceCommit': report['commit'], 'archive': 'state.tar',
                       'archiveBytes': size, 'archiveSha256': digest, 'manifestSha256': manifest_digest, 'entries': len(entries)}
            ops.atomic_json(partial / 'manifest.json', summary)
            resuming = True; ops.resume(controller, units); paused = False
            os.rename(partial, final)
            journal_path(settings).unlink(); published = True
            return {'snapshot': 'learnharness/state.tar', 'bytes': size, 'entries': len(entries), 'servicesResumed': len(units), 'sourceCommit': report['commit']}
        finally:
            if paused and not resuming:
                ops.resume(controller, units); journal_path(settings).unlink()
            if not published and not journal_path(settings).exists(): discard_partial(value)


def recover(settings, controller, *, fixture=False):
    with ops.bounded_operation(settings.timeout), ops.file_lock(settings.root / '.release-update.lock'):
        path = journal_path(settings)
        if not path.exists(): return {'recovered': 0}
        value = validate_pause(settings, ops.read_json(path), fixture=fixture)
        require(ops.process_identity(value['owner']['pid']) != value['owner'], 'The global pause owner is still running.')
        with RegistryLock(settings, adopted=value['usersLock']), ops.file_lock(settings.root / '.deployment.lock'):
            value = {**value, 'owner': ops.process_identity()}; ops.atomic_json(path, value)
            controller.validate(value['units']); ops.resume(controller, value['units'])
            discarded = discard_partial(value)
            path.unlink()
            return {'recovered': len(value['units']), 'partialDiscarded': discarded}


def valid_entry(name, entry):
    ops.member_name(name)
    require(name != 'manifest.json' and len(name.encode()) <= 4096 and isinstance(entry, dict), 'Invalid snapshot member.')
    expected = {'type', 'mode', 'uid', 'gid', 'mtimeNs'}
    require(entry.get('type') in ('file', 'directory'), 'Unsupported snapshot member type.')
    if entry['type'] == 'file': expected |= {'size', 'sha256'}
    require(set(entry) == expected and all(type(entry[k]) is int for k in ('mode', 'uid', 'gid', 'mtimeNs')) and 0 <= entry['mode'] <= 0o777 and 0 <= entry['uid'] <= 2147483647 and 0 <= entry['gid'] <= 2147483647 and entry['mtimeNs'] >= 0, 'Invalid snapshot ownership or mode.')
    if entry['type'] == 'file': require(type(entry['size']) is int and 0 <= entry['size'] <= 2**63-1 and isinstance(entry['sha256'], str) and SHA256.fullmatch(entry['sha256']), 'Invalid snapshot file metadata.')



def validate_coverage(manifest, live_root):
    require(manifest['sourceRoot'] == str(live_root), 'The snapshot belongs to another deployment root.')
    expected_exclusions = {'accounts/users.json.lock', 'gateway-state/account-status', 'private/global-backup-pause.json'}
    require(isinstance(manifest['transientExclusions'], list) and len(manifest['transientExclusions']) == len(expected_exclusions) and all(isinstance(x, str) for x in manifest['transientExclusions']) and set(manifest['transientExclusions']) == expected_exclusions, 'The snapshot has unsupported omissions.')
    coverage = manifest['coverage']; entries = manifest['entries']
    require(isinstance(coverage, dict) and {'profile', 'accounts', 'gateway-state', 'private', 'deploy', 'current-release.txt'}.issubset(coverage), 'The snapshot coverage is incomplete.')
    for name, item in coverage.items():
        require(name in COVERED_ROOTS | ROOT_LOCKS and isinstance(item, dict) and set(item) == {'role', 'reason', 'type', 'mode', 'uid', 'gid'}, 'The snapshot contains unclassified root coverage.')
        if name in COVERED_ROOTS:
            require(item['role'] == 'covered' and name in entries, 'A covered root is absent from the snapshot.')
            require(all(item[k] == entries[name][k] for k in ('type', 'mode', 'uid', 'gid')), 'A covered root disagrees with its inventory.')
        else:
            require(item['role'] == 'transient' and name not in entries, 'A transient lock must not be restored.')
    for name in entries:
        root = PurePosixPath(name).parts[0]
        allowed_unit = name in {'system', 'system/units', *('system/units/' + unit for unit in UNITS)}
        require(root in COVERED_ROOTS or allowed_unit, 'A snapshot member is outside its declared roots.')
        require(name not in expected_exclusions and not name.startswith('gateway-state/account-status/'), 'A transient authority or lock was unexpectedly archived.')
    image_inventory(manifest['images'], manifest['release'], {'commit': manifest['sourceCommit']})


def raw_tar_digest(path, budget):
    """Bound raw headers before TarFile can allocate long-name metadata."""
    checksum = hashlib.sha256(); total = 0; headers = 0; pending_long = False
    with path.open('rb') as stream:
        def read(size):
            nonlocal total
            value = stream.read(size); total += len(value)
            require(total <= budget, 'The raw archive exceeds its declared size bound.')
            checksum.update(value); return value
        while True:
            header = read(512)
            require(len(header) == 512, 'The snapshot tar is truncated.')
            if header == bytes(512):
                require(not pending_long and read(512) == bytes(512), 'The snapshot tar end marker is invalid.')
                for chunk in iter(lambda: read(65536), b''): require(not any(chunk), 'Unexpected trailing snapshot data.')
                break
            try: item = tarfile.TarInfo.frombuf(header, 'utf-8', 'strict')
            except (tarfile.HeaderError, UnicodeError): raise ops.BackupError('Invalid raw tar metadata.') from None
            headers += 1; require(headers <= ENTRY_LIMIT * 2 + 1, 'Too many raw tar headers.')
            require(item.type in (tarfile.REGTYPE, tarfile.AREGTYPE, tarfile.DIRTYPE, tarfile.GNUTYPE_LONGNAME) and 0 <= item.size <= budget, 'Unsupported raw tar header.')
            if item.type == tarfile.GNUTYPE_LONGNAME:
                require(not pending_long and 0 < item.size <= 4097, 'Oversized or repeated GNU long-name metadata.')
                pending_long = True
            else:
                require(item.type != tarfile.DIRTYPE or item.size == 0, 'A tar directory contains data.')
                pending_long = False
            remaining = (item.size + 511) // 512 * 512
            while remaining:
                chunk = read(min(remaining, 65536)); require(chunk, 'The snapshot member is truncated.'); remaining -= len(chunk)
    return checksum.hexdigest(), total


def apply_metadata(path, entry, *, timestamps=True):
    info = path.lstat()
    if (info.st_uid, info.st_gid) != (entry['uid'], entry['gid']): os.chown(path, entry['uid'], entry['gid'], follow_symlinks=False)
    os.chmod(path, entry['mode'], follow_symlinks=False)
    if timestamps: os.utime(path, ns=(entry['mtimeNs'], entry['mtimeNs']), follow_symlinks=False)
    result = path.lstat()
    require((result.st_uid, result.st_gid, stat.S_IMODE(result.st_mode)) == (entry['uid'], entry['gid'], entry['mode']), 'Restored UID/GID/mode verification failed.')


def restore(snapshot_directory, target, *, live_root=ROOT):
    snapshot_directory, target = Path(snapshot_directory), Path(target)
    ops.no_symlink_components(snapshot_directory); ops.no_symlink_components(target)
    require(snapshot_directory.is_dir() and not snapshot_directory.stat().st_mode & 0o077, 'The source snapshot must be private.')
    require(not target.exists() and not target.is_symlink() and target.parent.is_dir(), 'Restore requires a new target with an existing parent.')
    require(not ops.inside(target, live_root) and not ops.inside(live_root, target) and not ops.inside(target, snapshot_directory) and not ops.inside(snapshot_directory, target), 'Restore cannot overlap live data or its input snapshot.')
    summary = ops.read_json(snapshot_directory / 'manifest.json', 262144)
    require(isinstance(summary, dict) and set(summary) == {'schemaVersion', 'release', 'sourceCommit', 'archive', 'archiveBytes', 'archiveSha256', 'manifestSha256', 'entries'} and summary['schemaVersion'] == 1 and summary['archive'] == 'state.tar' and type(summary['archiveBytes']) is int and 0 < summary['archiveBytes'] <= 2**63-1 and type(summary['entries']) is int and 0 <= summary['entries'] <= ENTRY_LIMIT and all(isinstance(summary[k], str) and SHA256.fullmatch(summary[k]) for k in ('archiveSha256', 'manifestSha256')),
            'The snapshot summary is invalid.')
    archive_path = snapshot_directory / 'state.tar'; ops.private_regular(archive_path)
    require(archive_path.stat().st_size == summary['archiveBytes'], 'The snapshot size is inconsistent.')
    require(shutil.disk_usage(target.parent).free >= summary['archiveBytes'] + MANIFEST_LIMIT, 'The restore destination has insufficient free space.')
    checksum, size = raw_tar_digest(archive_path, summary['archiveBytes'])
    require(size == summary['archiveBytes'] and checksum == summary['archiveSha256'], 'The snapshot archive checksum is invalid.')
    stage = Path(tempfile.mkdtemp(prefix='.learnharness-global-restore-', dir=target.parent)); os.chmod(stage, 0o700)
    try:
        manifest = None; seen = set(); total = 0
        with tarfile.open(archive_path, mode='r|') as archive:
            for item in archive:
                name = ops.member_name(item.name.rstrip('/') if item.isdir() else item.name)
                require(name not in seen and (item.isfile() or item.isdir()) and not item.issparse(), 'Duplicate or unsupported snapshot member.')
                seen.add(name); require(len(seen) <= ENTRY_LIMIT + 1, 'Too many snapshot members.')
                if name == 'manifest.json':
                    require(len(seen) == 1 and item.isfile() and item.size <= MANIFEST_LIMIT, 'The internal manifest must be first and bounded.')
                    encoded = archive.extractfile(item).read()
                    require(hashlib.sha256(encoded).hexdigest() == summary['manifestSha256'], 'The internal manifest checksum is invalid.')
                    manifest = json.loads(encoded)
                    require(isinstance(manifest, dict) and set(manifest) == {'schemaVersion', 'sourceRoot', 'created', 'release', 'sourceCommit', 'images', 'coverage', 'transientExclusions', 'entries'} and manifest['schemaVersion'] == 1 and isinstance(manifest['entries'], dict) and len(manifest['entries']) == summary['entries'] and manifest['release'] == summary['release'] and manifest['sourceCommit'] == summary['sourceCommit'], 'The internal manifest schema is invalid.')
                    require(isinstance(manifest['sourceCommit'], str) and FULL_COMMIT.fullmatch(manifest['sourceCommit']) and isinstance(manifest['release'], str) and RELEASE.fullmatch(manifest['release']), 'The source revision is invalid.')
                    for entry_name, entry in manifest['entries'].items(): valid_entry(entry_name, entry)
                    validate_coverage(manifest, live_root)
                    require(sum(e.get('size', 0) for e in manifest['entries'].values()) <= summary['archiveBytes'], 'Restored files exceed the declared snapshot bound.')
                    continue
                require(manifest is not None and name in manifest['entries'], 'An unlisted snapshot member was found.')
                entry = manifest['entries'][name]
                require((item.isdir()) == (entry['type'] == 'directory') and (item.mode, item.uid, item.gid, item.mtime) == (entry['mode'], entry['uid'], entry['gid'], entry['mtimeNs'] // 1000000000), 'A tar member disagrees with its ownership metadata.')
                destination = stage.joinpath(*PurePosixPath(name).parts)
                if item.isdir(): destination.mkdir(mode=0o700, parents=True, exist_ok=True); continue
                require(item.size == entry['size'], 'A tar member disagrees with its size metadata.')
                total += item.size; require(total <= summary['archiveBytes'], 'Restored files exceed the declared snapshot bound.')
                destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                hashed = hashlib.sha256()
                with destination.open('xb') as output:
                    incoming = archive.extractfile(item)
                    for chunk in iter(lambda: incoming.read(65536), b''): hashed.update(chunk); output.write(chunk)
                    output.flush(); os.fsync(output.fileno())
                require(hashed.hexdigest() == entry['sha256'], 'A restored file checksum is invalid.')
                apply_metadata(destination, entry)
        require(manifest is not None and seen == {'manifest.json', *manifest['entries']}, 'The snapshot is incomplete.')
        entries = manifest['entries']
        # No live activation. Only these explicitly transient/authority files change.
        rotated = ops.rotate_account_authorities(stage)
        account_entry = entries['accounts/users.json']; apply_metadata(stage / 'accounts/users.json', account_entry, timestamps=False)
        state = stage / 'gateway-state'
        require('gateway-state' in entries and entries['gateway-state']['type'] == 'directory', 'The gateway state directory is missing.')
        state.mkdir(mode=0o700, exist_ok=True)
        for name, value in (('sessions.json', {'version': 1, 'sessions': []}), ('handoffs.json', {'version': 1, 'handoffs': []})):
            ops.atomic_json(state / name, value)
            source = entries.get('gateway-state/' + name, {**entries['gateway-state'], 'mode': 0o600})
            apply_metadata(state / name, {**source, 'mode': 0o600}, timestamps=False)
        shutil.rmtree(state / 'account-status', ignore_errors=True)
        (state / 'account-status').mkdir(mode=0o700)
        apply_metadata(state / 'account-status', {**entries['gateway-state'], 'mode': 0o700}, timestamps=False)
        for name, entry in reversed(list(entries.items())):
            if entry['type'] == 'directory': apply_metadata(stage / name, entry)
        ops.atomic_json(stage / 'RESTORE_REPORT.json', {'schemaVersion': 1, 'release': manifest['release'], 'sourceCommit': manifest['sourceCommit'], 'entries': len(entries), 'accountAuthoritiesRotated': rotated, 'sessionsRevoked': True, 'leasesCleared': True, 'ownershipPreserved': True, 'productionActivated': False})
        os.rename(stage, target)
        return {'entries': len(entries), 'accountAuthoritiesRotated': rotated, 'ownershipPreserved': True, 'productionActivated': False}
    finally:
        if stage.exists(): shutil.rmtree(stage)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation', choices=('snapshot', 'recover', 'restore'))
    parser.add_argument('--snapshot', type=Path)
    parser.add_argument('--target', type=Path)
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args(argv)
    try:
        dry = os.environ.get('BACKUP_DRY_RUN', 'no')
        require(dry in ('yes', 'no'), 'BACKUP_DRY_RUN must be yes or no.')
        if args.operation == 'snapshot' and (args.dry_run or dry == 'yes'):
            require(not args.snapshot and not args.target, 'Snapshot does not accept restore paths.')
            result = {'dryRun': True, 'servicesPaused': 0, 'filesCreated': 0}
        elif args.operation == 'restore':
            require(args.snapshot and args.target and not args.dry_run and dry != 'yes', 'Restore requires explicit snapshot and new target paths.')
            with ops.bounded_operation(TIMEOUT): result = restore(args.snapshot, args.target)
        else:
            require(not args.snapshot and not args.target and not args.dry_run, 'Unexpected operational arguments.')
            if args.operation == 'snapshot': require(os.environ.get('BACKUP_MODE_NAME') == 'history', 'The hook requires the existing global history job environment.')
            value = os.environ.get('BACKUP_STAGING_DIR') if args.operation == 'snapshot' else None
            settings = Settings.create(staging=Path(value) if value else None)
            controller = Controller(settings)
            result = snapshot(settings, controller) if args.operation == 'snapshot' else recover(settings, controller)
        print(json.dumps(result, separators=(',', ':'))); return 0
    except ops.BackupError as error:
        # Only our fixed, vetted operational messages: never captured subprocess
        # output, source filenames, credentials or file bytes. Missing provenance
        # must be explicit to the global operator before any service pause.
        print(str(error), file=sys.stderr)
        return 1
    except (OSError, ValueError, tarfile.TarError):
        print('Global LearnHarness snapshot refused; inspect private service/journal state before retrying.', file=sys.stderr)
        return 1


if __name__ == '__main__': sys.exit(main())
