"""Real disposable Git repositories; no checkout file is an export input."""
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch


MODULE = Path(__file__).parents[1] / 'export-source.py'
SPEC = importlib.util.spec_from_file_location('source_export', MODULE)
exporter = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = exporter
SPEC.loader.exec_module(exporter)


class FailedArchive:
    def __init__(self, value): self.stdout = io.BytesIO(value)
    def wait(self, timeout=None): return 1
    def poll(self): return 1
    def kill(self): pass


class SourceExportTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='lh-source-export-')
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name).resolve()
        self.repo = self.base / 'repo'; self.repo.mkdir()
        self.git('init', '--quiet')
        self.output, self.report = self.base / 'source.tar', self.base / 'source.json'
        self.write('README.md', 'committed public source\n')
        self.write('src/auth/contract.ts', 'export const legitimateAuthSource = true;\n')
        self.write('docs/auth.md', 'legitimate authentication documentation\n')
        self.write('examples/plugins/widget/dist/bundle.js', 'tracked SDK demonstration\n')
        self.write('tests/fixtures/sessions.jsonl', '{"synthetic":true}\n')
        self.write('a file with spaces.txt', 'literal pathspec\n')
        self.commit = self.record()

    def git(self, *args):
        result = subprocess.run(['git', '-c', 'core.hooksPath=/dev/null',
                                 '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
                                 '-C', str(self.repo), *args], stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, timeout=30, check=True)
        return result.stdout

    def write(self, name, content):
        file = self.repo / name; file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(content); return file

    def record(self):
        self.git('add', '--all', '--force')
        self.git('commit', '--quiet', '-m', 'Synthetic fixture')
        return self.git('rev-parse', 'HEAD').decode().strip()

    def run_export(self, **options):
        return exporter.export_source(self.repo, self.commit, self.output, self.report, **options)

    def files(self):
        with tarfile.open(self.output) as archive:
            return {member.name: archive.extractfile(member).read() for member in archive if member.isfile()}

    def assert_unpublished(self):
        self.assertFalse(self.output.exists()); self.assertFalse(self.report.exists())
        self.assertEqual(list(self.base.glob('.source-export-*')), [])

    def test_export_contains_only_exact_committed_public_source(self):
        self.write('README.md', 'DIRTY CHECKOUT MUST NEVER EXPORT')
        self.write('untracked.txt', 'UNTRACKED MUST NEVER EXPORT')
        self.write('data/personal/records.json', 'REAL LOCAL DATA MUST NEVER OPEN')
        self.write('.env.actual-private', 'UNTRACKED PRIVATE MUST NEVER OPEN')
        value = self.run_export()
        files = self.files()
        self.assertEqual(files['README.md'], b'committed public source\n')
        self.assertIn('src/auth/contract.ts', files)
        self.assertIn('docs/auth.md', files)
        self.assertIn('examples/plugins/widget/dist/bundle.js', files)
        self.assertIn('tests/fixtures/sessions.jsonl', files)
        self.assertIn('a file with spaces.txt', files)
        self.assertNotIn('untracked.txt', files)
        self.assertNotIn(b'DIRTY CHECKOUT', self.output.read_bytes())
        self.assertNotIn(b'PRIVATE MUST', self.output.read_bytes())
        self.assertEqual(self.output.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.report.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.output.stat().st_nlink, 1)
        self.assertEqual(value, json.loads(self.report.read_text()))
        self.assertEqual(value['archiveSha256'], hashlib.sha256(self.output.read_bytes()).hexdigest())
        self.assertEqual(value['commit'], self.commit)

    def test_tracked_sensitive_and_generated_members_are_filtered(self):
        forbidden = ['data/private.json', '.env.example', 'nested/.env.template', 'auth.json.backup',
                     'nested/credentials.json', 'nested/provider-credentials.json.tmp', 'nested/users.json.old',
                     'profile/state', 'profiles/owner/state', 'accounts/registry', 'gateway-state/state',
                     'private/settings', 'backups/archive', 'acme/challenge', 'toolchain/node',
                     'auth/token', 'credentials/token', 'captures/raw', 'raw-captures/raw',
                     '.next/chunk', 'node_modules/module', '.sdk/types', 'nested/.sdk/types',
                     'dist/generated', 'core-plugins/bundle', '.core-plugins-tmp/bundle',
                     'public/plugin-authoring/generated.zip', '.memory/log', '.fresh-data/log',
                     'real-data-extraction/capture', 'sessions.json', 'sessions.json.tmp',
                     'handoffs.json', 'handoffs.json.old']
        for name in forbidden:
            self.write(name, 'TRACKED PRIVATE SENTINEL')
        self.commit = self.record()
        value = self.run_export()
        files = self.files()
        self.assertTrue(set(forbidden).isdisjoint(files))
        self.assertNotIn(b'TRACKED PRIVATE SENTINEL', self.output.read_bytes())
        self.assertEqual({entry['path'] for entry in value['excluded']}, set(forbidden))
        self.assertIn('examples/plugins/widget/dist/bundle.js', files)
        self.assertIn('src/auth/contract.ts', files)
        self.assertIn('tests/fixtures/sessions.jsonl', files)

    def test_dry_run_proves_source_without_any_artifacts(self):
        value = self.run_export(dry_run=True)
        self.assertTrue(value['dryRun'])
        self.assert_unpublished()
        written = self.run_export()
        self.assertEqual(value['archiveSha256'], written['archiveSha256'])

    def test_full_commit_required_and_tags_cannot_substitute_another_object(self):
        for commit in ('HEAD', self.commit[:12], '--all', '0' * 40):
            with self.assertRaises(exporter.SourceError):
                exporter.export_source(self.repo, commit, self.output, self.report)
            self.assert_unpublished()
        self.git('tag', '-a', 'annotated', '-m', 'fixture')
        tag = self.git('rev-parse', 'annotated').decode().strip()
        with self.assertRaises(exporter.SourceError):
            exporter.export_source(self.repo, tag, self.output, self.report)
        self.assert_unpublished()

    def test_existing_outputs_and_symlinks_are_never_overwritten(self):
        self.output.write_bytes(b'preserve')
        with self.assertRaises(exporter.SourceError): self.run_export()
        self.assertEqual(self.output.read_bytes(), b'preserve')
        self.output.unlink(); self.report.symlink_to(self.base / 'absent')
        with self.assertRaises(exporter.SourceError): self.run_export()
        self.assertTrue(self.report.is_symlink())

    def test_nonzero_git_archive_status_does_not_publish_valid_tar_prefix(self):
        payload = self.git('archive', '--format=tar', self.commit)
        with patch.object(exporter.Git, 'open_archive', return_value=FailedArchive(payload)):
            with self.assertRaises(exporter.SourceError): self.run_export()
        self.assert_unpublished()

    def test_export_ignore_and_export_subst_are_refused_for_allowed_blobs(self):
        for attribute in ('export-ignore', 'export-subst'):
            self.write('.gitattributes', 'README.md ' + attribute + '\n')
            self.write('README.md', '$Format:%H$\n')
            self.commit = self.record()
            with self.assertRaises(exporter.SourceError): self.run_export()
            self.assert_unpublished()

    def test_relative_confined_links_and_directory_links_are_preserved(self):
        self.write('src/example.txt', 'public example')
        (self.repo / 'alias').symlink_to('README.md')
        (self.repo / 'source-dir').symlink_to('src')
        (self.repo / 'nested-alias').symlink_to('source-dir/example.txt')
        self.commit = self.record()
        value = self.run_export()
        with tarfile.open(self.output) as archive:
            for name, target in [('alias', 'README.md'), ('source-dir', 'src'), ('nested-alias', 'source-dir/example.txt')]:
                self.assertTrue(archive.getmember(name).issym())
                self.assertEqual(archive.getmember(name).linkname, target)
        self.assertEqual(value['symlinks'], 3)

    def test_escaping_absolute_filtered_and_cyclic_links_are_refused(self):
        self.write('data/private', 'must not dereference')
        for target in ('../outside', '/etc/passwd', 'data/private', 'missing', 'link'):
            link = self.repo / 'link'
            if link.is_symlink(): link.unlink()
            link.symlink_to(target)
            self.commit = self.record()
            with self.subTest(target=target), self.assertRaises(exporter.SourceError): self.run_export()
            self.assert_unpublished()

    def test_tar_hardlinks_and_special_members_are_refused(self):
        for kind in (tarfile.LNKTYPE, tarfile.FIFOTYPE):
            data = io.BytesIO()
            with tarfile.open(fileobj=data, mode='w') as archive:
                member = tarfile.TarInfo('README.md'); member.type = kind; member.linkname = 'docs/auth.md'
                archive.addfile(member)
            with patch.object(exporter.Git, 'open_archive', return_value=FailedArchive(data.getvalue())):
                with self.assertRaises(exporter.SourceError): self.run_export()
            self.assert_unpublished()

    def test_publication_race_preserves_existing_report_and_removes_own_archive(self):
        original = os.link
        def raced(source, destination, **kwargs):
            if Path(destination) == self.report:
                self.report.write_bytes(b'another publisher')
            return original(source, destination, **kwargs)
        with patch.object(exporter.os, 'link', side_effect=raced):
            with self.assertRaises(exporter.SourceError): self.run_export()
        self.assertFalse(self.output.exists())
        self.assertEqual(self.report.read_bytes(), b'another publisher')
        self.assertEqual(list(self.base.glob('.source-export-*')), [])

    def test_git_commands_disable_hooks_and_ignore_injected_git_environment(self):
        git = exporter.Git(self.repo)
        self.assertIn('core.hooksPath=/dev/null', git.command(['status']))
        self.assertIn('--no-replace-objects', git.command(['status']))
        with patch.dict(os.environ, {'GIT_DIR': '/not-the-fixture', 'GIT_CONFIG_COUNT': '1'}):
            result = self.run_export()
        self.assertEqual(result['commit'], self.commit)

    def test_git_replacement_cannot_change_the_requested_commit_provenance(self):
        original = self.commit
        self.write('README.md', 'replacement must not be exported\n')
        replacement = self.record()
        self.git('replace', original, replacement)
        self.assertEqual(self.git('show', original + ':README.md'), b'replacement must not be exported\n')
        self.commit = original
        result = self.run_export()
        self.assertEqual(result['commit'], original)
        self.assertEqual(self.files()['README.md'], b'committed public source\n')

    def test_signature_display_configuration_cannot_execute_external_program(self):
        body = self.git('cat-file', 'commit', self.commit)
        header, message = body.split(b'\n\n', 1)
        signed = header + b'\ngpgsig -----BEGIN PGP SIGNATURE-----\n FAKE\n -----END PGP SIGNATURE-----\n\n' + message
        result = subprocess.run(['git', '-c', 'core.hooksPath=/dev/null', '-C', str(self.repo),
                                 'hash-object', '-t', 'commit', '-w', '--stdin'], input=signed,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True)
        self.commit = result.stdout.decode().strip()
        marker = self.base / 'external-program-executed'
        program = self.base / 'fake-gpg'
        program.write_text('#!/bin/sh\ntouch ' + str(marker) + '\nexit 1\n')
        program.chmod(0o700)
        self.git('config', 'log.showSignature', 'true')
        self.git('config', 'gpg.program', str(program))
        self.run_export()
        self.assertFalse(marker.exists())
        self.assertEqual(self.files()['README.md'], b'committed public source\n')
        self.assertEqual(exporter.git_environment()['GIT_NO_LAZY_FETCH'], '1')

    def test_only_filtered_commit_cannot_fall_back_to_exporting_everything(self):
        self.git('rm', '-r', '--quiet', '.')
        self.write('data/private', 'PRIVATE ONLY')
        self.commit = self.record()
        with self.assertRaises(exporter.SourceError): self.run_export()
        self.assert_unpublished()

    def test_unsupported_submodule_is_refused_without_checkout_or_fetch(self):
        self.git('update-index', '--add', '--cacheinfo', '160000,' + self.commit + ',external-source')
        self.git('commit', '--quiet', '-m', 'Synthetic gitlink')
        self.commit = self.git('rev-parse', 'HEAD').decode().strip()
        with self.assertRaises(exporter.SourceError): self.run_export()
        self.assert_unpublished()

    def test_paths_and_blob_bounds_are_enforced_before_publication(self):
        for value in ('/absolute', '../outside', 'a/../outside', 'a//file', 'a\\file', 'C:drive'):
            with self.subTest(value=value), self.assertRaises(exporter.SourceError): exporter.safe_name(value)
        with patch.object(exporter, 'MAX_FILE_BYTES', 1):
            with self.assertRaises(exporter.SourceError): self.run_export()
        self.assert_unpublished()


if __name__ == '__main__': unittest.main()
