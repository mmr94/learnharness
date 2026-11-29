#!/usr/bin/env python3
"""Prepare Mac-owned backup keys and private configuration; never transfer or activate."""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys


SERVER_ROOT = PurePosixPath('/var/www/learnharness')
PRIVATE_NAME = re.compile(r'\.env\.[A-Za-z0-9][A-Za-z0-9._-]{0,79}\Z')
FINGERPRINT = re.compile(r'(?:[A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})\Z')
KEY_IDENTITY = 'LearnHarness dedicated backup encryption'
POLICY_FIELDS = ('keepDaily', 'keepWeekly', 'maxBytes', 'minFreeBytes', 'maxRestoreBytes', 'timeoutSeconds')


class SetupError(ValueError):
    """Only fixed messages are exposed; subprocess output is never logged."""


def require(condition, message):
    if not condition:
        raise SetupError(message)


def private_output(path):
    path = Path(path)
    require(path.is_absolute() and '..' not in path.parts, 'Use an absolute canonical output path.')
    require(PRIVATE_NAME.fullmatch(path.name) is not None and not path.name.endswith('.example'),
            'Private outputs must use an ignored .env.* name, excluding example files.')
    require(path.parent.is_dir() and path.parent.resolve() == path.parent,
            'The output parent must already exist at its canonical path.')
    require(not path.parent.stat().st_mode & 0o022, 'The output parent must not be writable by other users.')
    require(not path.exists() and not path.is_symlink(), 'The output must be new; nothing is overwritten.')
    return path


def write_private(path, data):
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(descriptor, 'wb') as stream:
            os.fchmod(stream.fileno(), 0o600)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
    except BaseException:
        path.unlink(missing_ok=True)
        raise


def execute(command, *, input=None):
    try:
        result = subprocess.run(command, input=input, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, timeout=180, check=False)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise SetupError('The dedicated GPG operation failed or timed out.') from error
    if result.returncode:
        raise SetupError('The dedicated GPG operation failed.')
    return result.stdout


def validate_expiration(value):
    require(isinstance(value, str), 'Key expiration must be explicit.')
    if value == '0':
        return value
    if re.fullmatch(r'[1-9][0-9]{0,4}[dwmy]', value):
        return value
    try:
        parsed = dt.date.fromisoformat(value)
    except ValueError as error:
        raise SetupError('Use an explicit GPG expiration: 0, a duration, or a future ISO date.') from error
    require(parsed.isoformat() == value and parsed > dt.datetime.now(dt.timezone.utc).date(),
            'The explicit expiration date must be in the future.')
    return value


def primary_fingerprint(listing):
    primary = []
    primary_count = 0
    expect_primary = False
    try:
        for line in listing.decode('utf-8').splitlines():
            fields = line.split(':')
            if fields[0] == 'pub':
                primary_count += 1
                expect_primary = True
            elif fields[0] == 'sub':
                expect_primary = False
            elif fields[0] == 'fpr' and expect_primary:
                require(len(fields) > 9 and FINGERPRINT.fullmatch(fields[9]) is not None,
                        'GPG did not report the expected dedicated fingerprint.')
                primary.append(fields[9].upper())
                expect_primary = False
    except UnicodeDecodeError as error:
        raise SetupError('GPG did not report the expected dedicated fingerprint.') from error
    require(primary_count == len(primary) == 1, 'The dedicated keyring must contain exactly one primary key.')
    return primary[0]


def keygen(directory, expires, *, passphrase=None, unprotected=False, dry_run=False,
           platform=None, runner=execute):
    require((platform or sys.platform) == 'darwin', 'Private backup keys may only be generated on the Mac.')
    directory = private_output(directory)
    expires = validate_expiration(expires)
    require(type(unprotected) is bool and (passphrase is not None) != unprotected,
            'Choose passphrase input or explicit unprotected private-key storage.')
    if passphrase is not None:
        require(isinstance(passphrase, bytes) and 0 < len(passphrase) <= 4096
                and not any(value in passphrase for value in (b'\0', b'\r', b'\n')),
                'Passphrase input must be nonempty and contain no line breaks.')
    if dry_run:
        return {'operation': 'keygen', 'dryRun': True, 'created': False}
    # mkdir is exclusive. This private reservation is removed on every failure.
    directory.mkdir(mode=0o700)
    home = directory / 'gnupg'
    common = ['gpg', '--no-options', '--homedir', str(home), '--batch', '--no-tty']
    secret_input = (passphrase if passphrase is not None else b'') + b'\n'
    protected = ['--pinentry-mode', 'loopback', '--passphrase-fd', '0']
    success = False
    home_created = False
    try:
        os.chmod(directory, 0o700)
        home.mkdir(mode=0o700)
        home_created = True
        os.chmod(home, 0o700)
        runner([*common, *protected, '--quick-generate-key', KEY_IDENTITY, 'rsa3072', 'encr', expires], input=secret_input)
        fingerprint = primary_fingerprint(runner([*common, '--with-colons', '--fingerprint', '--list-keys']))
        public = runner([*common, '--armor', '--export', fingerprint])
        secret = runner([*common, *protected, '--armor', '--export-secret-keys', fingerprint], input=secret_input)
        require(public.startswith(b'-----BEGIN PGP PUBLIC KEY BLOCK-----')
                and secret.startswith(b'-----BEGIN PGP PRIVATE KEY BLOCK-----'),
                'GPG did not produce both expected key exports.')
        write_private(directory / 'publickey.asc', public)
        write_private(directory / 'secretkey.asc', secret)
        metadata = {'version': 1, 'fingerprint': fingerprint, 'algorithm': 'rsa3072',
                    'usage': 'encryption', 'expires': expires, 'privateKeyProtected': not unprotected}
        write_private(directory / 'fingerprint.json', (json.dumps(metadata, separators=(',', ':')) + '\n').encode())
        success = True
        return {'operation': 'keygen', 'dryRun': False, 'created': True,
                'privateKeyRemainsOnMac': True}
    except (OSError, subprocess.SubprocessError) as error:
        raise SetupError('Key preparation failed; no completed key directory was published.') from error
    finally:
        # Close only the dedicated agent, never the user's regular GPG agent.
        if home_created:
            try:
                runner(['gpgconf', '--homedir', str(home), '--kill', 'gpg-agent'])
            except Exception:
                pass
        if not success:
            shutil.rmtree(directory)


def server_path(value):
    require(isinstance(value, str) and value.startswith('/') and not value.startswith('//')
            and all(32 <= ord(character) < 127 for character in value) and '\\' not in value,
            'Server paths must be explicit normalized absolute paths.')
    path = PurePosixPath(value)
    require(str(path) == value and '..' not in path.parts and '.' not in path.parts,
            'Server paths must be explicit normalized absolute paths.')
    return path


def overlaps(first, second):
    return first == second or first in second.parents or second in first.parents


def server_configuration(values):
    fields = {'destination', 'recipientFingerprint', 'gnupgHome', *POLICY_FIELDS}
    require(isinstance(values, dict) and set(values) == fields,
            'Every server configuration parameter must be supplied explicitly.')
    destination, home = (server_path(values[key]) for key in ('destination', 'gnupgHome'))
    protected = [SERVER_ROOT / name for name in ('profile', 'profiles', 'accounts', 'gateway-state', 'deploy', 'private', 'releases')]
    public = [SERVER_ROOT / 'public', SERVER_ROOT / '.next', PurePosixPath('/usr/share/nginx/html'), PurePosixPath('/var/www/html')]
    require(not any(overlaps(destination, path) for path in protected)
            and not any(destination == path or path in destination.parents for path in public),
            'The server destination overlaps a live, private, or public application path.')
    require(not overlaps(destination, home), 'Backup storage and its public keyring must be separate.')
    fingerprint = values['recipientFingerprint']
    require(isinstance(fingerprint, str) and FINGERPRINT.fullmatch(fingerprint) is not None,
            'A complete recipient fingerprint is required.')
    require(all(type(values[key]) is int and values[key] >= 0 for key in POLICY_FIELDS),
            'All policy parameters must be explicit nonnegative integers.')
    require(1 <= values['keepDaily'] + values['keepWeekly'] <= 10000,
            'Retention must explicitly retain at least one archive and be bounded.')
    require(min(values['maxBytes'], values['maxRestoreBytes']) >= 1024
            and 1 <= values['timeoutSeconds'] <= 600,
            'Archive limits and the operation timeout are invalid.')
    return {'root': str(SERVER_ROOT), **values, 'recipientFingerprint': fingerprint.upper()}


def render_server_config(output, values, *, dry_run=False):
    config = server_configuration(values)
    output = private_output(output)
    if not dry_run:
        write_private(output, (json.dumps(config, indent=2) + '\n').encode())
    return {'operation': 'render-server-config', 'dryRun': dry_run, 'created': not dry_run,
            'productionActivated': False}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='operation', required=True)
    keys = commands.add_parser('keygen')
    keys.add_argument('--directory', type=Path, required=True)
    keys.add_argument('--expires', required=True)
    protection = keys.add_mutually_exclusive_group(required=True)
    protection.add_argument('--passphrase-stdin', action='store_true')
    protection.add_argument('--unprotected-private-key', action='store_true')
    keys.add_argument('--dry-run', action='store_true')
    server = commands.add_parser('render-server-config')
    server.add_argument('--output', type=Path, required=True)
    for flag in ('destination', 'recipient-fingerprint', 'gnupg-home'):
        server.add_argument('--' + flag, required=True)
    for flag in ('keep-daily', 'keep-weekly', 'max-bytes', 'min-free-bytes', 'max-restore-bytes', 'timeout-seconds'):
        server.add_argument('--' + flag, required=True, type=int)
    server.add_argument('--dry-run', action='store_true')
    args = parser.parse_args(argv)
    try:
        if args.operation == 'keygen':
            require(sys.platform == 'darwin', 'Private backup keys may only be generated on the Mac.')
            phrase = None
            if args.passphrase_stdin and not args.dry_run:
                require(not sys.stdin.isatty(), 'Passphrase batch input must come from a private pipe, not an echoing terminal.')
                phrase = sys.stdin.buffer.read(4098)
                if phrase.endswith(b'\n'):
                    phrase = phrase[:-1]
            elif args.passphrase_stdin:
                phrase = b'dry-run-placeholder'
            result = keygen(args.directory, args.expires, passphrase=phrase,
                            unprotected=args.unprotected_private_key, dry_run=args.dry_run)
        else:
            values = {'destination': args.destination, 'recipientFingerprint': args.recipient_fingerprint,
                      'gnupgHome': args.gnupg_home, 'keepDaily': args.keep_daily,
                      'keepWeekly': args.keep_weekly, 'maxBytes': args.max_bytes,
                      'minFreeBytes': args.min_free_bytes, 'maxRestoreBytes': args.max_restore_bytes,
                      'timeoutSeconds': args.timeout_seconds}
            result = render_server_config(args.output, values, dry_run=args.dry_run)
        print(json.dumps(result, separators=(',', ':')))
        return 0
    except (SetupError, OSError, subprocess.SubprocessError) as error:
        message = str(error) if isinstance(error, SetupError) else 'Private backup preparation failed.'
        print(message, file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
