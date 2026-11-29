"""Preparation only: fake GPG, private temporary fixtures, no network or keys."""
from copy import deepcopy
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


MODULE = Path(__file__).parents[1] / 'mac-backup-setup.py'
SPEC = importlib.util.spec_from_file_location('mac_backup_setup', MODULE)
setup = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(setup)
FINGERPRINT = 'A' * 40
PHRASE = b'synthetic-passphrase-never-printed'


class FakeGPG:
    def __init__(self, failure=None):
        self.calls = []
        self.failure = failure

    def __call__(self, command, *, input=None):
        self.calls.append((command, input))
        if self.failure and self.failure in command:
            raise setup.SetupError('The dedicated GPG operation failed.')
        if '--list-keys' in command:
            return ('pub:::::::::\nfpr:::::::::' + FINGERPRINT + ':\n').encode()
        if '--export' in command:
            return b'-----BEGIN PGP PUBLIC KEY BLOCK-----\nsynthetic public\n'
        if '--export-secret-keys' in command:
            return b'-----BEGIN PGP PRIVATE KEY BLOCK-----\nsynthetic private\n'
        return b''


class MacBackupSetupTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='lh-mac-setup-')
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.directory = self.root / '.env.backup-keys'
        self.output = self.root / '.env.backup-server-config'
        self.gpg = FakeGPG()
        self.values = {
            'destination': '/var/www/learnharness/backups',
            'recipientFingerprint': FINGERPRINT.lower(),
            'gnupgHome': '/var/www/learnharness/private/backup-public-keyring',
            'keepDaily': 2, 'keepWeekly': 1, 'maxBytes': 1048576,
            'minFreeBytes': 2097152, 'maxRestoreBytes': 1048576,
            'timeoutSeconds': 60,
        }

    def generate(self, **options):
        return setup.keygen(self.directory, '1y', platform='darwin',
                            runner=self.gpg, **options)

    def test_protected_generation_uses_stdin_and_private_dedicated_files(self):
        result = self.generate(passphrase=PHRASE)
        self.assertTrue(result['privateKeyRemainsOnMac'])
        self.assertEqual(self.directory.stat().st_mode & 0o777, 0o700)
        self.assertEqual((self.directory / 'gnupg').stat().st_mode & 0o777, 0o700)
        for name in ('publickey.asc', 'secretkey.asc', 'fingerprint.json'):
            self.assertEqual((self.directory / name).stat().st_mode & 0o777, 0o600)
        metadata = json.loads((self.directory / 'fingerprint.json').read_text())
        self.assertEqual(metadata['fingerprint'], FINGERPRINT)
        self.assertEqual(metadata['expires'], '1y')
        self.assertTrue(metadata['privateKeyProtected'])
        for command, incoming in self.gpg.calls:
            self.assertNotIn(PHRASE.decode(), ' '.join(command))
            self.assertNotIn(command[0], ('ssh', 'scp', 'rsync', 'launchctl', 'systemctl'))
            self.assertIn(str(self.directory / 'gnupg'), command)
            if '--quick-generate-key' in command or '--export-secret-keys' in command:
                self.assertIn('--passphrase-fd', command)
                self.assertEqual(incoming, PHRASE + b'\n')
        self.assertEqual(self.gpg.calls[-1][0][0], 'gpgconf')
        self.assertNotIn(PHRASE.decode(), json.dumps(result))

    def test_unprotected_storage_requires_explicit_choice(self):
        for options in ({}, {'unprotected': True, 'passphrase': PHRASE}, {'passphrase': b''}):
            with self.assertRaises(setup.SetupError): self.generate(**options)
        self.assertFalse(self.directory.exists())
        self.generate(unprotected=True)
        metadata = json.loads((self.directory / 'fingerprint.json').read_text())
        self.assertFalse(metadata['privateKeyProtected'])
        self.assertEqual(self.gpg.calls[0][1], b'\n')

    def test_dry_run_does_not_read_commands_or_create_files(self):
        result = self.generate(passphrase=PHRASE, dry_run=True)
        self.assertTrue(result['dryRun'])
        self.assertFalse(self.directory.exists())
        self.assertEqual(self.gpg.calls, [])

    def test_linux_generation_is_refused_before_creating_anything(self):
        with self.assertRaisesRegex(setup.SetupError, 'only.*Mac'):
            setup.keygen(self.directory, '0', unprotected=True,
                         platform='linux', runner=self.gpg)
        self.assertFalse(self.directory.exists())
        self.assertEqual(self.gpg.calls, [])
        with patch.object(setup.sys, 'platform', 'linux'), patch.object(setup.sys.stdin, 'read', side_effect=AssertionError('No passphrase may be read')):
            self.assertEqual(setup.main(['keygen', '--directory', str(self.directory), '--expires', '0', '--passphrase-stdin']), 1)

    def test_passphrase_batch_input_refuses_echoing_terminal(self):
        with patch.object(setup.sys, 'platform', 'darwin'), patch.object(setup.sys.stdin, 'isatty', return_value=True):
            self.assertEqual(setup.main(['keygen', '--directory', str(self.directory), '--expires', '0', '--passphrase-stdin']), 1)
        self.assertFalse(self.directory.exists())

    def test_failures_remove_only_new_directory_and_kill_dedicated_agent(self):
        for failure in ('--quick-generate-key', '--export-secret-keys'):
            self.gpg = FakeGPG(failure=failure)
            sentinel = self.root / 'sentinel'; sentinel.write_text('preserve')
            with self.assertRaises(setup.SetupError): self.generate(passphrase=PHRASE)
            self.assertFalse(self.directory.exists())
            self.assertEqual(sentinel.read_text(), 'preserve')
            self.assertEqual(self.gpg.calls[-1][0], ['gpgconf', '--homedir', str(self.directory / 'gnupg'), '--kill', 'gpg-agent'])

    def test_keyring_initialization_failure_removes_its_new_reservation(self):
        original = Path.mkdir
        def unavailable(path, *args, **kwargs):
            if path == self.directory / 'gnupg':
                raise OSError('Synthetic keyring allocation failure')
            return original(path, *args, **kwargs)
        with patch.object(Path, 'mkdir', unavailable), self.assertRaises(setup.SetupError):
            self.generate(unprotected=True)
        self.assertFalse(self.directory.exists())
        self.assertEqual(self.gpg.calls, [])

    def test_no_overwrite_or_symlink_following(self):
        self.directory.mkdir(); sentinel = self.directory / 'sentinel'; sentinel.write_text('preserve')
        with self.assertRaises(setup.SetupError): self.generate(unprotected=True)
        self.assertEqual(sentinel.read_text(), 'preserve')
        alias = self.root / 'alias'; alias.symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(setup.SetupError):
            setup.private_output(alias / '.env.new')
        self.output.symlink_to(self.root / 'absent')
        with self.assertRaises(setup.SetupError): setup.render_server_config(self.output, self.values)

    def test_examples_and_nonignored_names_cannot_hold_private_outputs(self):
        for name in ('public-config.json', '.env.example', '.env.backup.example', '.env.', '.env.backup\nsecret'):
            with self.subTest(name=name), self.assertRaises(setup.SetupError):
                setup.private_output(self.root / name)

    def test_expiration_is_explicit_and_literal(self):
        for value in ('', '--help', '0\n', '1y\n', '1900-01-01', '1 hour', None):
            with self.subTest(value=value), self.assertRaises(setup.SetupError):
                setup.validate_expiration(value)
        for value in ('0', '1y', '12m', '999d', '2099-01-01'):
            self.assertEqual(setup.validate_expiration(value), value)

    def test_ambiguous_or_missing_gpg_fingerprint_refuses_export(self):
        for text in (b'pub:::::::::\n', b'fpr:::::::::' + FINGERPRINT.encode() + b':\n',
                     ('pub:::::::::\nfpr:::::::::' + FINGERPRINT + ':\npub:::::::::\n').encode(),
                     ('pub:::::::::\nfpr:::::::::' + FINGERPRINT + ':\npub:::::::::\nfpr:::::::::' + FINGERPRINT + ':\n').encode()):
            with self.assertRaises(setup.SetupError): setup.primary_fingerprint(text)

    def test_server_configuration_has_exact_engine_fields_and_no_mac_resolution(self):
        result = setup.render_server_config(self.output, self.values)
        self.assertFalse(result['productionActivated'])
        value = json.loads(self.output.read_text())
        example = json.loads((MODULE.parent / 'backup-config.example.json').read_text())
        self.assertEqual(set(value), set(example))
        self.assertEqual(value['root'], '/var/www/learnharness')
        self.assertEqual(value['destination'], self.values['destination'])
        self.assertEqual(value['gnupgHome'], self.values['gnupgHome'])
        self.assertEqual(value['recipientFingerprint'], FINGERPRINT)
        self.assertEqual(self.output.stat().st_mode & 0o777, 0o600)
        before = self.output.read_bytes()
        with self.assertRaises(setup.SetupError): setup.render_server_config(self.output, self.values)
        self.assertEqual(self.output.read_bytes(), before)

    def test_server_dry_run_creates_nothing(self):
        result = setup.render_server_config(self.output, self.values, dry_run=True)
        self.assertFalse(result['created']); self.assertTrue(result['dryRun'])
        self.assertFalse(self.output.exists())

    def test_server_paths_are_structural_posix_and_keep_private_areas_separate(self):
        for field, value in (
            ('destination', '/var/www/learnharness/profile'),
            ('destination', '/var/www/learnharness'),
            ('destination', '/var/www/learnharness/public/archives'),
            ('destination', '/usr/share/nginx/html/archive'),
            ('destination', '/var/www/html/archive'),
            ('destination', '/var/www/learnharness/backups/../profile'),
            ('destination', '//var/www/learnharness/backups'),
            ('destination', '/var/www//learnharness/backups'),
            ('destination', '/var/www/learnharness/backups/'),
            ('destination', '/var/www/learnharness/backups\n'),
            ('gnupgHome', '/var/www/learnharness/backups/keyring'),
            ('gnupgHome', '~/.gnupg'),
        ):
            with self.subTest(field=field, value=value), self.assertRaises(setup.SetupError):
                setup.server_configuration({**self.values, field: value})

    def test_policy_has_no_defaults_and_rejects_invalid_values(self):
        for field in self.values:
            value = deepcopy(self.values); del value[field]
            with self.subTest(missing=field), self.assertRaises(setup.SetupError): setup.server_configuration(value)
        for patch_values in ({'keepDaily': None}, {'keepDaily': True}, {'keepDaily': -1},
                             {'keepDaily': 0, 'keepWeekly': 0}, {'maxBytes': 100},
                             {'timeoutSeconds': 601}, {'recipientFingerprint': 'user@example.invalid'}):
            with self.subTest(patch=patch_values), self.assertRaises(setup.SetupError):
                setup.server_configuration({**self.values, **patch_values})

    def test_command_errors_do_not_print_subprocess_stderr(self):
        failure = subprocess.CompletedProcess([], 1, stdout=b'', stderr=PHRASE)
        with patch.object(setup.subprocess, 'run', return_value=failure) as run:
            with self.assertRaises(setup.SetupError) as raised: setup.execute(['gpg', '--batch'], input=PHRASE)
        self.assertNotIn(PHRASE.decode(), str(raised.exception))
        self.assertEqual(run.call_args.kwargs['stderr'], subprocess.DEVNULL)
        self.assertNotIn('shell', run.call_args.kwargs)

    def test_cli_requires_every_policy_and_key_protection_choice(self):
        for args in (['render-server-config', '--output', str(self.output)],
                     ['keygen', '--directory', str(self.directory), '--expires', '0']):
            result = subprocess.run([sys.executable, str(MODULE), *args], capture_output=True, text=True)
            self.assertEqual(result.returncode, 2)
        self.assertFalse(self.output.exists()); self.assertFalse(self.directory.exists())


if __name__ == '__main__':
    unittest.main()
