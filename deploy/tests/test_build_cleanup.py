import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tarfile
import tempfile
import time
import unittest

REPOSITORY = Path(__file__).resolve().parents[2]
NODE = shutil.which('node')
COMMIT = 'a' * 40


@unittest.skipUnless(NODE, 'Node is required for the build wrapper fixtures.')
class BuildCleanupTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='lh-build-evidence-')
        self.root = Path(self.temporary.name).resolve()
        (self.root / 'bootstrap').mkdir(mode=0o700)
        (self.root / 'tooling/scripts').mkdir(parents=True)
        self.wrapper = (REPOSITORY / 'deploy/build-release.mjs').read_bytes()
        self.helper = (REPOSITORY / 'scripts/cleanup-build-images.mjs').read_bytes()

    def tearDown(self):
        self.temporary.cleanup()

    def source(self, *, old=False, incompatible=False, missing_helper=False, bad_hash=False):
        helper = b'export const deliberatelyIncompatible = true;\n' if incompatible else self.helper
        if not missing_helper:
            (self.root / 'tooling/scripts/cleanup-build-images.mjs').write_bytes(helper)
        files = {'Dockerfile': b'FROM node:test\nCOPY . /app\n',
                 'gateway/Dockerfile': b'FROM node:test\nCOPY gateway /app/gateway\nCOPY public/learning-sw.js /app/public/learning-sw.js\n',
                 'gateway/server.mjs': b'// synthetic gateway\n', 'LICENSE': b'AGPL-3.0-only\n',
                 'app/manifest.ts': b'// synthetic manifest\n', 'public/learning-sw.js': b'// synthetic worker\n',
                 'public/icons/icon-192.png': b'synthetic192', 'public/icons/icon-512.png': b'synthetic512',
                 'public/icons/apple-touch-icon.png': b'synthetic180',
                 'public/SHOULD-NOT-ENTER-GATEWAY.txt': b'unselected public source\n'}
        if not old:
            files.update({'deploy/build-release.mjs': self.wrapper, 'scripts/cleanup-build-images.mjs': helper})
        archive = self.root / 'source.tar'
        with tarfile.open(archive, 'w:') as stream:
            for name, data in files.items():
                entry = tarfile.TarInfo(name)
                entry.size = len(data)
                entry.mode = 0o644
                stream.addfile(entry, io.BytesIO(data))
        archive.chmod(0o600)
        report = {'version': 1, 'dryRun': False, 'commit': COMMIT,
                  'archiveSha256': '0' * 64 if bad_hash else hashlib.sha256(archive.read_bytes()).hexdigest(),
                  'archiveBytes': archive.stat().st_size}
        (self.root / 'source.json').write_text(json.dumps(report))
        (self.root / 'source.json').chmod(0o600)

    def execute(self, scenario):
        result = subprocess.run([NODE, str(REPOSITORY / 'deploy/tests/build-cleanup-fixture.mjs'),
                                 str(REPOSITORY), str(self.root), scenario],
                                capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def assert_private_evidence(self, value):
        directory = Path(value['receiptDirectory'])
        self.assertEqual(directory.stat().st_mode & 0o777, 0o700)
        for item in directory.iterdir():
            if item.is_file():
                self.assertEqual(item.stat().st_mode & 0o777, 0o600)
        serialized = (directory / 'receipt.json').read_text()
        self.assertNotIn('Config.Env', serialized)
        self.assertEqual(value['lockArguments'].count('/var/www/learnharness/.release-update.lock'), 1)

    def test_simulation_collects_private_proofs_without_mutation(self):
        self.source()
        value = self.execute('simulation')
        self.assertEqual(value['exitCode'], 0)
        self.assertEqual(value['receipt']['appCommit'], COMMIT)
        self.assertEqual(value['receipt']['toolCommit'], COMMIT)
        self.assertEqual(value['receipt']['daemon'], 'daemon-fixture')
        self.assertEqual(value['receipt']['maintenance']['status'], 'proposed')
        self.assertIn('sha256:' + 'd' * 64, value['remaining'])
        self.assertFalse(any(call[:2] == ['image', 'tag'] or call[:2] == ['image', 'rm'] for call in value['calls']))
        self.assertEqual(value['inputHash'], hashlib.sha256((self.root / 'source.tar').read_bytes()).hexdigest())
        self.assert_private_evidence(value)

    def test_apply_removes_only_new_log_proven_image_after_sync_receipt(self):
        self.source()
        value = self.execute('apply')
        self.assertEqual(value['exitCode'], 0)
        self.assertTrue(value['progressPersisted'])
        self.assertNotIn('sha256:' + 'd' * 64, value['remaining'])
        for letter in ('a', 'b', 'c', 'e'):
            self.assertIn('sha256:' + letter * 64, value['remaining'])
        self.assertEqual(value['receipt']['maintenance']['result']['removed'], ['sha256:' + 'd' * 64])
        self.assert_private_evidence(value)

    def test_build_argv_labels_both_images_with_verified_app_commit(self):
        self.source()
        for scenario, memory, quota, image in (
            ('simulation', '6g', '200000', 'learnharness-personal:candidate'),
            ('gateway', '1g', '100000', 'learnharness-gateway:candidate'),
        ):
            with self.subTest(scenario=scenario):
                value = self.execute(scenario)
                builds = [call[1:] for call in value['calls'] if call[0] == 'build']
                self.assertEqual(builds, [[
                    'build', '--force-rm', '--label', 'org.opencontainers.image.revision=' + COMMIT,
                    '--memory=' + memory, '--memory-swap=' + memory,
                    '--cpu-period=100000', '--cpu-quota=' + quota,
                    '--iidfile', value['receipt']['build']['iidFile'], '-t', image,
                    '-f', 'Dockerfile', '-',
                ]])
                self.assertEqual(value['receipt']['appCommit'], COMMIT)

    def test_invalid_commit_provenance_never_reaches_docker_build(self):
        self.source()
        report_file = self.root / 'source.json'
        report = json.loads(report_file.read_text())
        for invalid in ('short', 'A' * 40, COMMIT + '\n--label=unexpected', None):
            with self.subTest(invalid=invalid):
                report['commit'] = invalid
                report_file.write_text(json.dumps(report))
                value = self.execute('bad-source')
                self.assertEqual(value['exitCode'], 2)
                self.assertEqual(value['receipt']['maintenance']['error'], 'INVALID_EXPORT_REPORT')
                self.assertFalse(value['built'])
                self.assertFalse(any(call[0] == 'build' for call in value['calls']))

    def test_failed_build_keeps_original_exit_status_and_curates_its_cache(self):
        self.source()
        value = self.execute('build-failure')
        self.assertEqual(value['exitCode'], 7)
        self.assertEqual(value['receipt']['build']['exitCode'], 7)
        self.assertEqual(value['receipt']['maintenance']['status'], 'completed')
        self.assertNotIn('sha256:' + 'd' * 64, value['remaining'])

    def test_global_diff_without_this_build_log_never_attributes_an_image(self):
        self.source()
        value = self.execute('unproven-extra')
        self.assertEqual(value['exitCode'], 0)
        self.assertIn('sha256:' + '8' * 64, value['remaining'])
        self.assertNotIn('sha256:' + '8' * 64, value['receipt']['maintenance']['proposed'])

    def test_ambiguous_prefix_and_daemon_change_refuse_without_deletion(self):
        self.source()
        value = self.execute('ambiguous-prefix')
        self.assertEqual(value['exitCode'], 2)
        self.assertEqual(value['receipt']['maintenance']['error'], 'INVOCATION_IMAGE_ID_NOT_UNAMBIGUOUS')
        self.assertFalse(any(call[:2] == ['image', 'tag'] for call in value['calls']))
        value = self.execute('daemon-switch')
        self.assertEqual(value['exitCode'], 2)
        self.assertEqual(value['receipt']['maintenance']['error'], 'DOCKER_DAEMON_CHANGED')
        self.assertFalse(any(call[:2] == ['image', 'tag'] for call in value['calls']))

    def test_progress_write_failure_stops_before_any_tag(self):
        self.source()
        value = self.execute('progress-failure')
        self.assertEqual(value['exitCode'], 2)
        self.assertEqual(value['receipt']['build']['status'], 'succeeded')
        self.assertFalse(any(call[:2] == ['image', 'tag'] for call in value['calls']))
        self.assertIn('sha256:' + 'd' * 64, value['remaining'])

    def test_explicit_protection_retains_new_image(self):
        self.source()
        value = self.execute('protect-new')
        self.assertEqual(value['exitCode'], 0)
        self.assertIn('sha256:' + 'd' * 64, value['remaining'])
        self.assertEqual(value['receipt']['maintenance']['proposed'], [])

    def test_bad_export_hash_never_builds(self):
        self.source(bad_hash=True)
        value = self.execute('bad-source')
        self.assertEqual(value['exitCode'], 2)
        self.assertFalse(value['built'])
        self.assertEqual(value['receipt']['maintenance']['error'], 'EXPORT_ARCHIVE_HASH_MISMATCH')

    def test_old_export_builds_without_fabricating_tool_commit_or_cleanup(self):
        self.source(old=True)
        value = self.execute('old-export')
        self.assertEqual(value['exitCode'], 0)
        self.assertEqual(value['receipt']['appCommit'], COMMIT)
        self.assertIsNone(value['receipt']['toolCommit'])
        self.assertEqual(value['receipt']['maintenance']['status'], 'disabled-unattested-tools')
        self.assertFalse(any(call[:2] == ['image', 'tag'] for call in value['calls']))
        value = self.execute('old-export-exclusive')
        self.assertEqual(value['exitCode'], 2)
        self.assertFalse(value['built'])
        self.assertEqual(value['receipt']['maintenance']['error'], 'EXCLUSIVE_MAINTENANCE_REQUIRES_ATTESTED_TOOLS')

    def test_old_export_is_not_blocked_by_unrelated_image_mount_guard(self):
        self.source(old=True)
        value = self.execute('old-export-image-mount')
        self.assertEqual(value['exitCode'], 0)
        self.assertTrue(value['built'])
        self.assertEqual(value['receipt']['maintenance']['status'], 'disabled-unattested-tools')
        self.assertFalse(any(call[:2] == ['container', 'inspect'] for call in value['calls']))

    def test_real_sigterm_forbids_maintenance_even_docker_exits_zero_or_seven(self):
        self.source()
        binary = self.root / 'fake-bin'
        binary.mkdir()
        fake = binary / 'docker'
        fake.write_text('#!/bin/sh\ntrap \'exit "$LH_CANCEL_EXIT"\' TERM\nprintf "ready\\n" > "$LH_CANCEL_READY"\nwhile :; do sleep 0.02; done\n')
        fake.chmod(0o700)
        for code in (0, 7):
            ready = self.root / ('cancel-ready-' + str(code))
            env = {**os.environ, 'PATH': str(binary) + ':' + os.environ['PATH'],
                   'LH_CANCEL_EXIT': str(code), 'LH_CANCEL_READY': str(ready)}
            process = subprocess.Popen([NODE, str(REPOSITORY / 'deploy/tests/build-cleanup-fixture.mjs'),
                str(REPOSITORY), str(self.root), 'cancel-exit' + str(code)],
                env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            try:
                deadline = time.monotonic() + 10
                while not ready.exists() and process.poll() is None and time.monotonic() < deadline:
                    time.sleep(0.01)
                self.assertTrue(ready.exists())
                process.send_signal(signal.SIGTERM)
                stdout, stderr = process.communicate(timeout=10)
                self.assertEqual(process.returncode, 0, stderr)
                value = json.loads(stdout)
                self.assertEqual(value['exitCode'], 143)
                self.assertEqual(value['receipt']['build']['status'], 'cancelled')
                self.assertTrue(value['receipt']['build']['cancelRequested'])
                self.assertEqual(value['receipt']['build']['exitCode'], code)
                self.assertEqual(value['receipt']['maintenance']['error'], 'BUILD_CANCELLED_MAINTENANCE_FORBIDDEN')
                self.assertFalse(any(call[:2] in (['image', 'tag'], ['image', 'rm']) for call in value['calls']))
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait()

    def test_incompatible_or_missing_helper_does_not_block_simple_build(self):
        self.source(incompatible=True)
        value = self.execute('incompatible')
        self.assertEqual(value['exitCode'], 0)
        self.assertEqual(value['receipt']['maintenance']['status'], 'disabled-incompatible-tools')
        (self.root / 'tooling/scripts/cleanup-build-images.mjs').unlink()
        value = self.execute('missing-helper')
        self.assertEqual(value['exitCode'], 0)
        self.assertIsNone(value['receipt']['toolCommit'])

    def test_gateway_projection_has_only_approved_public_members(self):
        self.source()
        value = self.execute('gateway')
        self.assertEqual(value['exitCode'], 0)
        with tarfile.open(Path(value['receiptDirectory']) / 'gateway-context.tar', 'r:') as stream:
            names = set(stream.getnames())
        self.assertEqual(names, {'Dockerfile', 'gateway/Dockerfile', 'gateway/server.mjs', 'LICENSE',
            'app/manifest.ts', 'public/learning-sw.js', 'public/icons/icon-192.png',
            'public/icons/icon-512.png', 'public/icons/apple-touch-icon.png'})
        self.assertNotEqual(value['inputHash'], hashlib.sha256((self.root / 'source.tar').read_bytes()).hexdigest())


@unittest.skipUnless(NODE, 'Node is required for shell adapter fixtures.')
class AdapterTests(unittest.TestCase):
    def test_outer_cli_relays_sigterm_and_waits_for_its_flock_child(self):
        with tempfile.TemporaryDirectory(prefix='lh-flock-signal-') as directory:
            root = Path(directory).resolve()
            fake = root / 'flock'
            events = root / 'events'
            fake.write_text('#!/usr/bin/env python3\nimport os,signal,sys,time\nfrom pathlib import Path\n'
                'assert "--no-fork" in sys.argv\np=Path(os.environ["LH_FLOCK_EVENTS"])\n'
                'def mark(value):\n with p.open("a") as f:f.write(value+"\\n")\n'
                'def stop(*_):\n mark("signal")\n time.sleep(0.2)\n mark("finished")\n sys.exit(0)\n'
                'signal.signal(signal.SIGTERM,stop)\nmark("started")\n'
                'while True:time.sleep(0.02)\n')
            fake.chmod(0o700)
            env = {**os.environ, 'PATH': str(root) + ':' + os.environ['PATH'], 'LH_FLOCK_EVENTS': str(events)}
            process = subprocess.Popen([NODE, str(REPOSITORY / 'deploy/build-release.mjs'),
                '--from-export', '--kind', 'app', '--release', 'candidate',
                '--source-archive', str(root / 'source.tar'), '--source-report', str(root / 'source.json')],
                env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            try:
                deadline = time.monotonic() + 10
                while not events.exists() and process.poll() is None and time.monotonic() < deadline:
                    time.sleep(0.01)
                self.assertTrue(events.exists())
                started = time.monotonic()
                process.send_signal(signal.SIGTERM)
                _, stderr = process.communicate(timeout=10)
                self.assertEqual(process.returncode, 143, stderr)
                self.assertGreaterEqual(time.monotonic() - started, 0.18)
                self.assertEqual(events.read_text().splitlines(), ['started', 'signal', 'finished'])
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait()

    def test_new_adapters_forward_one_proven_mode_without_ssh(self):
        with tempfile.TemporaryDirectory(prefix='lh-build-adapter-') as directory:
            root = Path(directory)
            fake = root / 'node'
            fake.write_text('#!/bin/sh\nprintf "%s\\n" "$@" > "$LH_ARGUMENTS"\n')
            fake.chmod(0o700)
            arguments = root / 'arguments'
            env = {**os.environ, 'NODE_BIN': str(fake), 'LH_ARGUMENTS': str(arguments)}
            for script, kind in [('publish.sh', 'app'), ('build-gateway.sh', 'gateway')]:
                result = subprocess.run(['sh', str(REPOSITORY / 'deploy' / script), 'candidate',
                    '--from-export', '--source-archive', '/explicit/source.tar', '--source-report',
                    '/explicit/source.json', '--exclusive-maintenance'], env=env, capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                values = arguments.read_text().splitlines()
                self.assertEqual(values[values.index('--kind') + 1], kind)
                self.assertEqual(values.count('--exclusive-maintenance'), 1)
                self.assertEqual(values.count('--from-export'), 1)

    def test_legacy_exclusive_is_refused_before_remote_or_build_operations(self):
        for script in ('publish.sh', 'build-gateway.sh'):
            result = subprocess.run(['sh', str(REPOSITORY / 'deploy' / script), 'candidate', '--exclusive-maintenance'],
                capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertNotIn('Connecting', result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main(verbosity=2)
