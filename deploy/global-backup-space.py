#!/usr/bin/env python3
"""Candidate sizing pass for the existing GNU tar backup; no archive is stored.

Receive the existing arrays, not backup.conf. Source options apply only to the
source pass: the existing script appends hook staging without those exclusions.
The caller retains its existing 1.15 multiplier, free-space test and policies.
"""
from __future__ import annotations

import argparse
import dataclasses
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys


BLOCK_BYTES = 512
END_BYTES = 2 * BLOCK_BYTES
TOTAL = re.compile(rb'Total bytes written: ([0-9]+)(?: \([^\r\n]*\))?\r?\n?\Z')
FLAGS = {'--ignore-failed-read', '--warning=no-file-changed',
         '--one-file-system', '--numeric-owner', '--acls', '--xattrs'}


class SizingError(ValueError):
    """Only fixed diagnostics; never echo filenames or subprocess output."""


def require(condition, message):
    if not condition:
        raise SizingError(message)


def environment():
    require(not os.environ.get('TAR_OPTIONS'), 'Nonempty TAR_OPTIONS requires a separate sizing review.')
    result = dict(os.environ)
    result['LC_ALL'] = 'C'
    return result


def validate_names(names):
    for name in names:
        require(isinstance(name, str) and name and '\0' not in name
                and not PurePosixPath(name).is_absolute()
                and '..' not in PurePosixPath(name).parts,
                'The caller supplied an unsafe archive member selection.')


def source_options(options):
    require(options.count('--create') == 1 and options.count('--file=-') == 1,
            'Expected the unchanged source create/file options.')
    result = []
    for option in options:
        require(isinstance(option, str) and '\0' not in option, 'Invalid source tar options.')
        if option in ('--create', '--file=-'):
            continue
        require(option in FLAGS or option.startswith('--exclude=')
                or option.startswith('--exclude-from='),
                'A source tar option requires an explicit sizing review.')
        result.append(option)
    return result


def record_bytes(tar, env):
    try:
        version = subprocess.run([tar, '--version'], stdin=subprocess.DEVNULL,
                                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                 check=False, env=env)
        defaults = subprocess.run([tar, '--show-defaults'], stdin=subprocess.DEVNULL,
                                  stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                  check=False, env=env)
    except OSError as error:
        raise SizingError('GNU tar is required for the existing backup sizing pass.') from error
    require(version.returncode == defaults.returncode == 0
            and version.stdout.startswith(b'tar (GNU tar)')
            and len(defaults.stdout) <= 16384,
            'GNU tar is required for the existing backup sizing pass.')
    factors = re.findall(rb'(?:^|\s)-b([1-9][0-9]*)(?=\s|$)', defaults.stdout)
    require(len(factors) == 1, 'Cannot determine the existing tar record size.')
    return int(factors[0]) * BLOCK_BYTES


def null_bytes(tar, options, directory, names, env, *, source):
    """GNU tar sizes metadata to /dev/null; stdout and diagnostics stay private."""
    if not names:
        return 0
    command = [tar, *options, '--create', '--file=/dev/null', '--totals',
               '--blocking-factor=1', '-C', str(directory), '--', *names]
    process = None
    totals = []
    try:
        process = subprocess.Popen(command, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                                   env=env)
        # Bound each read and retain only numeric totals, never diagnostic text.
        for line in iter(lambda: process.stderr.readline(65536), b''):
            match = TOTAL.fullmatch(line)
            if match:
                totals.append(int(match[1]))
                require(len(totals) == 1, 'GNU tar returned ambiguous sizing totals.')
        code = process.wait()
        require(code in ((0, 1) if source else (0,)) and len(totals) == 1,
                'GNU tar could not size the existing archive selection.')
        require(totals[0] >= END_BYTES and totals[0] % BLOCK_BYTES == 0,
                'GNU tar returned an invalid archive size.')
        return totals[0]
    except OSError as error:
        raise SizingError('GNU tar could not size the existing archive selection.') from error
    finally:
        if process is not None:
            if process.poll() is None:
                process.kill()
            process.wait()
            process.stderr.close()


@dataclasses.dataclass(frozen=True)
class Estimate:
    source_bytes: int
    staging_bytes: int
    raw_bytes: int
    kib: int


def estimate(options, includes, staging_names, staging_directory,
             *, source_root=Path('/'), tar='tar'):
    filtered = source_options(options)
    validate_names(includes)
    validate_names(staging_names)
    require(includes or staging_names, 'The existing archive selection is empty.')
    require(Path(source_root).is_dir() and Path(staging_directory).is_dir(),
            'An existing archive source directory is unavailable.')
    env = environment()
    record = record_bytes(tar, env)
    first = null_bytes(tar, filtered, source_root, includes, env, source=True)
    # Append detects the existing archive's format. GNU tar's ACL/xattr options
    # imply PAX, so match its timestamp/header overhead without enabling xattrs
    # for staging. An entirely excluded source has no format header to detect.
    staging_options = ['--format=posix'] if first > END_BYTES and any(
        flag in filtered for flag in ('--acls', '--xattrs')) else []
    # Deliberately no source excludes/ACL/xattr flags: match the existing append.
    second = null_bytes(tar, staging_options, staging_directory, staging_names, env, source=False)
    # Each -b1 pass ends with two zero blocks. Append replaces the first ending;
    # the final existing archive is padded to GNU tar's default record size.
    combined = first + second - (END_BYTES if first and second else 0)
    raw = ((combined + record - 1) // record) * record
    return Estimate(first, second, raw, (raw + 1023) // 1024)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--staging-dir', type=Path, required=True)
    parser.add_argument('--option-count', type=int, required=True)
    parser.add_argument('--include-count', type=int, required=True)
    parser.add_argument('arrays', nargs=argparse.REMAINDER)
    args = parser.parse_args(argv)
    try:
        values = args.arrays[1:] if args.arrays[:1] == ['--'] else args.arrays
        require(args.option_count >= 2 and args.include_count >= 0
                and args.option_count + args.include_count <= len(values),
                'Invalid archive array boundaries.')
        boundary = args.option_count + args.include_count
        result = estimate(values[:args.option_count], values[args.option_count:boundary],
                          values[boundary:], args.staging_dir)
        print(result.kib)
        return 0
    except (SizingError, OSError, ValueError):
        print('Existing backup archive sizing failed; no archive or policy was changed.', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
