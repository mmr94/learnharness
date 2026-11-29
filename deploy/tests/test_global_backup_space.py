"""Real GNU tar fixture parity; never invoke the server backup or real data."""
import importlib.util
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest import mock


MODULE = Path(__file__).parents[1] / 'global-backup-space.py'
SPEC = importlib.util.spec_from_file_location('global_backup_space', MODULE)
space = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = space
SPEC.loader.exec_module(space)


def gnu_tar():
    command = shutil.which('gtar') or shutil.which('tar')
    if command:
        result = subprocess.run([command, '--version'], capture_output=True)
        if result.returncode == 0 and result.stdout.startswith(b'tar (GNU tar)'):
            return command
    return None


TAR = gnu_tar()


class ContractTests(unittest.TestCase):
    def test_options_are_forwarded_without_reinterpreting_patterns(self):
        options = ['--create', '--file=-', '--one-file-system', '--exclude=*.tmp',
                   '--exclude=/var/www/node_modules', '--exclude-from=/private/list']
        self.assertEqual(space.source_options(options), options[2:])

    def test_unsupported_options_and_unsafe_names_refuse(self):
        for options in ([], ['--create', '--file=-', '--checkpoint-action=exec=never'],
                        ['--create', '--file=elsewhere']):
            with self.assertRaises(space.SizingError): space.source_options(options)
        for name in ('/absolute', '../outside', 'path/../outside', 'null\0name'):
            with self.assertRaises(space.SizingError): space.validate_names([name])

    def test_environment_override_is_refused_not_silently_ignored(self):
        with mock.patch.dict(os.environ, {'TAR_OPTIONS': '--exclude=unexpected'}):
            with self.assertRaises(space.SizingError): space.environment()

    def test_only_fixed_errors_are_printed(self):
        with tempfile.TemporaryDirectory() as directory:
            result = subprocess.run([sys.executable, str(MODULE), '--staging-dir', directory,
                '--option-count', '2', '--include-count', '1', '--', '--create', '--file=-',
                '../DO_NOT_PRINT_PRIVATE_PATH'], capture_output=True, text=True)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, '')
        self.assertNotIn('DO_NOT_PRINT_PRIVATE_PATH', result.stderr)


@unittest.skipUnless(TAR, 'Real GNU tar is required; run in the documented Linux fixture')
class RealTarParityTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='lh-global-space-')
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name).resolve()
        self.root = self.base / 'root'; self.root.mkdir()
        self.staging = self.base / 'staging'; self.staging.mkdir()
        self.options = ['--create', '--file=-', '--ignore-failed-read',
                        '--warning=no-file-changed', '--one-file-system',
                        '--numeric-owner', '--acls', '--xattrs']
        self.includes = ['var/www/app']
        self.stage_names = ['_databases', 'learnharness']
        self.write(self.root, 'var/www/app/source.txt', b'synthetic source' * 1000)
        self.write(self.root, 'var/www/app/.env.synthetic', b'synthetic private setting')
        self.write(self.staging, '_databases/database.dump', b'synthetic db snapshot' * 1000)
        self.write(self.staging, 'learnharness/state.tar', b'synthetic opaque state')

    def write(self, base, name, content):
        path = base / name; path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content); return path

    def archive(self, target):
        if self.includes:
            options = ['--file=' + str(target) if option == '--file=-' else option
                       for option in self.options]
            subprocess.run([TAR, *options, '-C', str(self.root), '--', *self.includes],
                           check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if self.stage_names:
            operation = '--append' if self.includes else '--create'
            subprocess.run([TAR, operation, '--file=' + str(target), '-C', str(self.staging),
                            '--', *self.stage_names], check=True, stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL)

    def snapshot(self, archive):
        with tarfile.open(archive) as stream:
            return [(member.name, member.type, member.size, member.linkname,
                     stream.extractfile(member).read() if member.isfile() else None)
                    for member in stream]

    def assert_parity(self):
        before, after = self.base / 'before.tar', self.base / 'after.tar'
        self.archive(before)
        prior_files = {p.relative_to(self.base) for p in self.base.rglob('*')}
        estimate = space.estimate(self.options, self.includes, self.stage_names, self.staging,
                                  source_root=self.root, tar=TAR)
        self.assertEqual({p.relative_to(self.base) for p in self.base.rglob('*')}, prior_files)
        self.archive(after)
        self.assertEqual(self.snapshot(before), self.snapshot(after))
        self.assertEqual(estimate.raw_bytes, before.stat().st_size)
        self.assertEqual(estimate.raw_bytes, after.stat().st_size)
        self.assertEqual(estimate.kib, (estimate.raw_bytes + 1023) // 1024)
        return estimate, self.snapshot(after)

    def test_same_member_list_and_exact_raw_bytes(self):
        estimate, members = self.assert_parity()
        self.assertGreater(estimate.staging_bytes, 10000)
        self.assertIn('var/www/app/.env.synthetic', [row[0] for row in members])

    def test_existing_exclusions_reduce_estimate_without_changing_archive(self):
        self.write(self.root, 'var/www/app/node_modules/huge.bin', b'x' * (2 * 1024 * 1024))
        self.write(self.root, 'var/www/app/cache.tmp', b'x' * (1024 * 1024))
        self.options.extend(['--exclude=*/node_modules', '--exclude=*.tmp'])
        estimate, members = self.assert_parity()
        self.assertLess(estimate.raw_bytes, 100000)
        self.assertFalse(any('node_modules' in row[0] or row[0].endswith('.tmp') for row in members))

    def test_hook_dump_exclusions_do_not_inherit_source_filters(self):
        self.options.extend(['--exclude=*.tmp', '--exclude=*.log', '--exclude=*/.env.*'])
        self.write(self.staging, '_databases/legitimate.tmp', b'synthetic dump' * 1000)
        self.write(self.staging, '_databases/.env.fixture', b'synthetic staging metadata')
        _, members = self.assert_parity()
        names = [row[0] for row in members]
        self.assertNotIn('var/www/app/.env.synthetic', names)
        self.assertIn('_databases/.env.fixture', names)
        self.assertIn('_databases/legitimate.tmp', names)

    def test_existing_2048_mib_exclusion_list_is_forwarded(self):
        huge = self.root / 'var/www/app/over-cap.bin'
        with huge.open('wb') as stream: stream.truncate(2048 * 1024 * 1024 + 1)
        listing = subprocess.run(['find', str(self.root / self.includes[0]), '-type', 'f',
            '-size', '+2048M', '-printf', '%f\n'], capture_output=True, check=True).stdout
        self.assertEqual(listing, b'over-cap.bin\n')
        excluded = self.staging / '_toobig.txt'
        excluded.write_text('var/www/app/over-cap.bin\n')
        self.options.append('--exclude-from=' + str(excluded))
        estimate, members = self.assert_parity()
        self.assertLess(estimate.raw_bytes, 100000)
        self.assertNotIn('var/www/app/over-cap.bin', [row[0] for row in members])

    def test_symlinks_hardlinks_and_duplicate_inputs_match_real_tar(self):
        path = self.root / 'var/www/app/source.txt'
        (path.parent / 'symbolic').symlink_to('source.txt')
        os.link(path, path.parent / 'hardlink')
        self.includes.append('var/www/app/source.txt')
        self.assert_parity()

    def test_xattr_headers_count_toward_estimate(self):
        if not hasattr(os, 'setxattr'): self.skipTest('xattrs unavailable')
        os.setxattr(self.root / 'var/www/app/source.txt', 'user.fixture', b'x' * 4096)
        self.assert_parity()

    def test_literal_spaces_newlines_and_leading_dash_in_members(self):
        self.write(self.root, 'var/www/app/a file\nwith newline', b'synthetic literal name')
        self.write(self.root, 'var/www/app/--checkpoint-action=never', b'plain filename')
        self.write(self.staging, '_databases/a dump with spaces', b'synthetic dump')
        self.assert_parity()

    def test_source_file_limit_does_not_apply_to_staging(self):
        # A small fixture-specific source exclusion represents the already-built
        # max-size list. The same basename in staging remains independently kept.
        self.write(self.root, 'var/www/app/large.bin', b'x' * 20000)
        self.write(self.staging, '_databases/large.bin', b'd' * 30000)
        excluded = self.staging / '_toobig.txt'
        excluded.write_text('var/www/app/large.bin\n')
        self.options.append('--exclude-from=' + str(excluded))
        _, members = self.assert_parity()
        names = [row[0] for row in members]
        self.assertNotIn('var/www/app/large.bin', names)
        self.assertIn('_databases/large.bin', names)

    def test_staging_only_archive(self):
        self.includes = []
        self.assert_parity()

    def test_sources_only_archive(self):
        self.stage_names = []
        self.assert_parity()

    def test_source_without_pax_options_uses_existing_gnu_append_format(self):
        self.options = [option for option in self.options if option not in ('--acls', '--xattrs')]
        self.assert_parity()

    def test_entirely_filtered_source_has_no_pax_header(self):
        self.options.append('--exclude=*')
        self.assert_parity()

    def test_missing_staging_member_fails_closed(self):
        with self.assertRaises(space.SizingError):
            space.estimate(self.options, self.includes, ['MISSING_PRIVATE_NAME'],
                           self.staging, source_root=self.root, tar=TAR)

    def test_cli_forwards_array_boundaries_and_emits_only_kib(self):
        # CLI source root is fixed to /. Use only this private fixture beneath it.
        includes = [(self.root / name).as_posix().lstrip('/') for name in self.includes]
        expected = space.estimate(self.options, includes, self.stage_names,
                                  self.staging, tar=TAR)
        env = dict(os.environ)
        env['PATH'] = str(Path(TAR).parent) + os.pathsep + env.get('PATH', '')
        result = subprocess.run([sys.executable, str(MODULE), '--staging-dir', str(self.staging),
            '--option-count', str(len(self.options)), '--include-count', str(len(includes)),
            '--', *self.options, *includes, *self.stage_names], capture_output=True, text=True, env=env)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout, str(expected.kib) + '\n')
        self.assertEqual(result.stderr, '')


if __name__ == '__main__': unittest.main()
