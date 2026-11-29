#!/usr/bin/env python3
"""Export only verified Git objects from an explicit full commit; never read checkout files."""
from __future__ import annotations

import argparse
import dataclasses
import fnmatch
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
import tarfile
import tempfile
import threading


MAX_ENTRIES = 100000
MAX_FILE_BYTES = 256 * 1024 * 1024
MAX_SOURCE_BYTES = 2 * 1024 * 1024 * 1024
MAX_RAW_BYTES = 4 * 1024 * 1024 * 1024
MAX_PATHSPEC_BYTES = 1024 * 1024
TIMEOUT_SECONDS = 300
FULL_COMMIT = re.compile(r'(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})\Z')
PRIVATE_ROOTS = {'data', 'profile', 'profiles', 'accounts', 'gateway-state', 'private',
                 'backups', 'acme', 'toolchain', 'auth', 'credentials', 'captures',
                 'dist', 'core-plugins', '.memory', '.fresh-data', 'real-data-extraction',
                 'raw-captures'}
DEPENDENCY_COMPONENTS = {'.git', '.next', 'node_modules', '.sdk'}


class SourceError(ValueError):
    """Fixed error messages never include file contents or local credentials."""


def require(condition, message):
    if not condition:
        raise SourceError(message)


def safe_name(name):
    require(isinstance(name, str) and name and not name.startswith('/') and '\\' not in name and ':' not in name,
            'A Git archive member has an unsafe path.')
    try:
        name.encode('utf-8')
    except UnicodeEncodeError as error:
        raise SourceError('Git paths must have a valid UTF-8 representation.') from error
    parts = name.split('/')
    require(all(part not in ('', '.', '..') for part in parts) and str(PurePosixPath(name)) == name,
            'A Git archive member has an unsafe path.')
    return name


def exclusion(name):
    parts = PurePosixPath(name).parts
    lower = [part.lower() for part in parts]
    if any(part.startswith('.env') for part in lower):
        return 'environment_component'
    if any(part.startswith(('auth.json', 'credentials.json', 'users.json'))
           or fnmatch.fnmatchcase(part, '*-credentials.json*') for part in lower):
        return 'credential_or_account_file'
    if any(part in DEPENDENCY_COMPONENTS for part in lower):
        return 'generated_dependency_component'
    if lower[0] in PRIVATE_ROOTS or lower[0].startswith('.core-plugins-'):
        return 'private_or_generated_root'
    if len(lower) == 1 and lower[0].startswith(('sessions.json', 'handoffs.json')):
        return 'root_session_state'
    if lower[:2] == ['public', 'plugin-authoring']:
        return 'generated_plugin_authoring'
    return None


def git_environment():
    result = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
    result.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull,
                  GIT_ATTR_NOSYSTEM='1', GIT_OPTIONAL_LOCKS='0', GIT_NO_LAZY_FETCH='1')
    return result


@dataclasses.dataclass(frozen=True)
class Entry:
    name: str
    mode: str
    oid: str
    size: int


class Git:
    def __init__(self, repository):
        self.repository = Path(repository)

    def command(self, args):
        return ['git', '--no-replace-objects', '-c', 'core.hooksPath=/dev/null', '-c', 'core.attributesFile=/dev/null',
                '--literal-pathspecs', '-C', str(self.repository), *args]

    def run(self, args):
        try:
            result = subprocess.run(self.command(args), env=git_environment(), stdin=subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30, check=False)
        except (OSError, subprocess.TimeoutExpired) as error:
            raise SourceError('Git metadata verification failed or timed out.') from error
        require(result.returncode == 0 and len(result.stdout) <= 32 * 1024 * 1024,
                'Git metadata verification failed or exceeded its bound.')
        return result.stdout

    def inspect(self, commit):
        require(isinstance(commit, str) and FULL_COMMIT.fullmatch(commit) is not None,
                'Supply one complete hexadecimal commit SHA, not a branch or abbreviation.')
        verified = self.run(['rev-parse', '--verify', '--end-of-options', commit + '^{commit}']).decode().strip()
        require(verified == commit.lower(), 'The requested object is not that exact commit.')
        raw_commit = self.run(['cat-file', 'commit', verified])
        algorithm = 'sha1' if len(verified) == 40 else 'sha256'
        require(hashlib.new(algorithm, f'commit {len(raw_commit)}\0'.encode() + raw_commit).hexdigest() == verified,
                'The commit object does not match its requested SHA.')
        commit_headers = raw_commit.split(b'\n\n', 1)[0].splitlines()
        committers = [line for line in commit_headers if line.startswith(b'committer ')]
        require(len(committers) == 1 and len(committers[0].rsplit(b' ', 2)) == 3,
                'The commit timestamp is invalid.')
        timestamp = committers[0].rsplit(b' ', 2)[1]
        require(timestamp.isdigit() and int(timestamp) <= 2**53, 'The commit timestamp is invalid.')
        allowed, removed = {}, []
        listing = self.run(['ls-tree', '-r', '-l', '-z', '--full-tree', verified])
        for record in listing.split(b'\0'):
            if not record:
                continue
            try:
                header, raw_name = record.split(b'\t', 1)
                mode, kind, oid, raw_size = header.decode('ascii').split()
                name = safe_name(raw_name.decode('utf-8'))
            except (UnicodeDecodeError, ValueError) as error:
                raise SourceError('Git tree metadata is malformed.') from error
            reason = exclusion(name)
            if reason:
                removed.append({'path': name, 'reason': reason})
                continue
            require(kind == 'blob' and mode in ('100644', '100755', '120000'),
                    'Allowed source contains an unsupported Git object or submodule.')
            require(FULL_COMMIT.fullmatch(oid) is not None and len(oid) == len(verified)
                    and raw_size.isdigit(), 'Git blob metadata is invalid.')
            size = int(raw_size)
            require(size <= MAX_FILE_BYTES and name not in allowed,
                    'A Git source blob is too large or duplicated.')
            allowed[name] = Entry(name, mode, oid, size)
        require(allowed and len(allowed) + len(removed) <= MAX_ENTRIES,
                'The commit has no allowed source or exceeds the entry bound.')
        require(sum(entry.size for entry in allowed.values()) <= MAX_SOURCE_BYTES,
                'The allowed Git source exceeds its byte bound.')
        require(sum(len(name.encode('utf-8')) + 1 for name in allowed) <= MAX_PATHSPEC_BYTES,
                'The literal Git path selection exceeds its argument bound.')
        return verified, int(timestamp), allowed, sorted(removed, key=lambda value: value['path'])

    def open_archive(self, commit, names):
        try:
            return subprocess.Popen(self.command(['archive', '--format=tar', commit, '--', *sorted(names)]),
                                    env=git_environment(), stdin=subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        except OSError as error:
            raise SourceError('Git archive could not be started.') from error


class BoundedReader:
    def __init__(self, source):
        self.source, self.total = source, 0

    def read(self, size=-1):
        value = self.source.read(size)
        self.total += len(value)
        require(self.total <= MAX_RAW_BYTES, 'Git archive exceeded its raw stream bound.')
        return value


class BlobReader:
    def __init__(self, source, size, algorithm):
        self.source, self.total = source, 0
        self.digest = hashlib.new(algorithm)
        self.digest.update(f'blob {size}\0'.encode())

    def read(self, size=-1):
        value = self.source.read(size)
        self.total += len(value)
        self.digest.update(value)
        return value


class ArchiveWriter:
    def __init__(self, stream=None):
        self.stream, self.digest, self.total = stream, hashlib.sha256(), 0

    def write(self, value):
        self.total += len(value)
        require(self.total <= MAX_SOURCE_BYTES + MAX_ENTRIES * 4096,
                'The filtered archive exceeded its output bound.')
        self.digest.update(value)
        if self.stream is not None:
            self.stream.write(value)
        return len(value)


def ancestors(names):
    result = set()
    for name in names:
        result.update(str(parent) for parent in PurePosixPath(name).parents if str(parent) != '.')
    return result


def validate_symlinks(links, names, directories):
    allowed = set(names) | directories
    for source, target in links.items():
        require(target and not target.startswith('/') and '\\' not in target and '\0' not in target,
                'A source symlink is absolute or unsafe.')
        stack = list(PurePosixPath(source).parent.parts)
        pending = target.split('/')
        visited = {source}
        while pending:
            component = pending.pop(0)
            if component in ('', '.'):
                continue
            if component == '..':
                require(stack, 'A source symlink escapes the export.')
                stack.pop()
                continue
            stack.append(component)
            candidate = '/'.join(stack)
            if candidate in links:
                require(candidate not in visited, 'Source symlink cycles are not supported.')
                visited.add(candidate)
                replacement = links[candidate]
                require(replacement and not replacement.startswith('/') and '\\' not in replacement,
                        'A source symlink is absolute or unsafe.')
                stack.pop()
                pending = replacement.split('/') + pending
            elif pending:
                require(candidate in directories, 'A source symlink traverses an unauthorized directory.')
        require('/'.join(stack) in allowed, 'A source symlink targets a filtered or missing member.')


def build_archive(git, commit, timestamp, entries, writer):
    process = git.open_archive(commit, entries)
    timed_out = [False]
    def expire():
        timed_out[0] = True
        process.kill()
    timer = threading.Timer(TIMEOUT_SECONDS, expire)
    timer.daemon = True
    timer.start()
    seen, seen_directories, links = set(), set(), {}
    directories = ancestors(entries)
    algorithm = 'sha1' if len(commit) == 40 else 'sha256'
    try:
        source = BoundedReader(process.stdout)
        with tarfile.open(fileobj=source, mode='r|') as incoming, tarfile.open(
                fileobj=writer, mode='w|', format=tarfile.PAX_FORMAT) as outgoing:
            for member in incoming:
                name = safe_name(member.name.rstrip('/') if member.isdir() else member.name)
                require(not member.islnk() and not member.issparse(), 'Hard links and sparse files are refused.')
                require(name not in seen and name not in seen_directories, 'Git archive contains duplicate members.')
                output = tarfile.TarInfo(name)
                output.mtime = timestamp
                output.uid = output.gid = 0
                output.uname = output.gname = ''
                if member.isdir():
                    require(name in directories and member.size == 0,
                            'Git archive contains an unauthorized directory.')
                    seen_directories.add(name)
                    output.type, output.mode = tarfile.DIRTYPE, 0o755
                    outgoing.addfile(output)
                    continue
                require(name in entries, 'Git archive contains a member outside the allowed Git tree.')
                entry = entries[name]
                seen.add(name)
                if member.issym():
                    require(entry.mode == '120000' and member.size == 0, 'Git archive changed a member type.')
                    try:
                        encoded = member.linkname.encode('utf-8')
                    except UnicodeEncodeError as error:
                        raise SourceError('A source symlink target is not valid UTF-8.') from error
                    digest = hashlib.new(algorithm, f'blob {len(encoded)}\0'.encode() + encoded).hexdigest()
                    require(len(encoded) == entry.size and digest == entry.oid,
                            'A symlink differs from its committed Git blob.')
                    links[name] = member.linkname
                    output.type, output.mode, output.linkname = tarfile.SYMTYPE, 0o777, member.linkname
                    outgoing.addfile(output)
                else:
                    require(member.isfile() and entry.mode in ('100644', '100755') and member.size == entry.size,
                            'Git archive changed a member type or size.')
                    output.size, output.mode = entry.size, (0o755 if entry.mode == '100755' else 0o644)
                    content = BlobReader(incoming.extractfile(member), entry.size, algorithm)
                    outgoing.addfile(output, content)
                    require(content.total == entry.size and content.digest.hexdigest() == entry.oid,
                            'Source content differs from its committed Git blob; export-subst is refused.')
            require(seen == set(entries), 'Git archive omitted allowed Git members; export-ignore is refused.')
            validate_symlinks(links, entries, directories)
        # Reach EOF and check Git itself, not merely a valid tar prefix.
        for _ in iter(lambda: source.read(65536), b''):
            pass
        require(process.wait(timeout=30) == 0 and not timed_out[0], 'Git archive failed or timed out; nothing was published.')
        return len(seen_directories), len(links)
    except (OSError, EOFError, tarfile.TarError, subprocess.SubprocessError) as error:
        raise SourceError('Git archive validation failed; nothing was published.') from error
    finally:
        timer.cancel()
        if process.poll() is None:
            process.kill()
        try:
            process.wait(timeout=5)
        except subprocess.SubprocessError:
            pass
        if process.stdout:
            process.stdout.close()


def new_output(path, suffix):
    path = Path(path).absolute()
    require('..' not in path.parts and path.suffix == suffix, 'Output paths must be normalized and use their required extension.')
    require(path.parent.is_dir() and path.parent.resolve() == path.parent,
            'Output parents must exist at canonical paths.')
    require(not path.exists() and not path.is_symlink(), 'Output files must be new; existing files are never overwritten.')
    return path


def owned_unlink(path, identity):
    try:
        current = path.lstat()
    except FileNotFoundError:
        return
    if (current.st_dev, current.st_ino) == identity:
        path.unlink()


def export_source(repository, commit, output, report, *, dry_run=False):
    output, report = new_output(output, '.tar'), new_output(report, '.json')
    require(output != report, 'Archive and report must use distinct output files.')
    git = Git(repository)
    verified, timestamp, entries, excluded = git.inspect(commit)
    stages, published = [], []
    try:
        if dry_run:
            writer = ArchiveWriter()
            directory_count, link_count = build_archive(git, verified, timestamp, entries, writer)
        else:
            descriptor, temporary = tempfile.mkstemp(prefix='.source-export-', suffix='.part', dir=output.parent)
            stage = Path(temporary); stages.append(stage)
            with os.fdopen(descriptor, 'wb') as stream:
                os.fchmod(stream.fileno(), 0o600)
                writer = ArchiveWriter(stream)
                directory_count, link_count = build_archive(git, verified, timestamp, entries, writer)
                stream.flush(); os.fsync(stream.fileno())
        value = {'version': 1, 'commit': verified, 'archiveSha256': writer.digest.hexdigest(),
                 'archiveBytes': writer.total, 'trackedIncluded': len(entries),
                 'directories': directory_count, 'symlinks': link_count,
                 'trackedExcluded': len(excluded), 'excluded': excluded, 'dryRun': dry_run}
        if not dry_run:
            descriptor, temporary = tempfile.mkstemp(prefix='.source-export-', suffix='.part', dir=report.parent)
            report_stage = Path(temporary); stages.append(report_stage)
            with os.fdopen(descriptor, 'w') as stream:
                os.fchmod(stream.fileno(), 0o600)
                json.dump(value, stream, ensure_ascii=True, indent=2)
                stream.write('\n'); stream.flush(); os.fsync(stream.fileno())
            for source, destination in ((stage, output), (report_stage, report)):
                identity = source.stat()
                os.link(source, destination, follow_symlinks=False)
                published.append((destination, (identity.st_dev, identity.st_ino)))
            for parent in {output.parent, report.parent}:
                descriptor = os.open(parent, os.O_RDONLY)
                try:
                    os.fsync(descriptor)
                finally:
                    os.close(descriptor)
        return value
    except (OSError, UnicodeError) as error:
        for path, identity in published:
            owned_unlink(path, identity)
        raise SourceError('Source publication failed; existing outputs were preserved.') from error
    except BaseException:
        for path, identity in published:
            owned_unlink(path, identity)
        raise
    finally:
        for stage in stages:
            stage.unlink(missing_ok=True)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--commit', required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--report', type=Path, required=True)
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args(argv)
    try:
        value = export_source(Path.cwd(), args.commit, args.output, args.report, dry_run=args.dry_run)
        print(json.dumps({key: value[key] for key in ('commit', 'archiveSha256', 'trackedIncluded', 'trackedExcluded', 'dryRun')}, separators=(',', ':')))
        return 0
    except (SourceError, OSError, ValueError):
        print('Source export refused; no incomplete archive or report was published.', file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print('Source export interrupted; no incomplete output was published.', file=sys.stderr)
        return 130


if __name__ == '__main__':
    sys.exit(main())
