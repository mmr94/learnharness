import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import types
import unittest

REPO = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location('profile_release', REPO / 'deploy/release-with-profile-point.py')
release = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(release)
NODE = shutil.which('node')
HASH = 'scrypt$65536$8$1$' + 'A' * 22 + '$' + 'A' * 86


def write(path, value, mode=0o600):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    path.write_text(value)
    path.chmod(mode)


class FakeController:
    def __init__(self, root, events):
        self.root, self.events = root, events
        self.current = 'phase1'
        self.current_gateway = 'phase1'
        self.running = True
        self.other_runtime = False
        self.fail_new = False
        self.fail_verify = False
        self.fail_old = False
        self.fail_group = False
        self.late_child = False

    def gateway_release(self):
        return self.current_gateway

    def images(self, tag, gateway_release=None):
        gateway = gateway_release or tag
        return {'app': 'sha256:' + ('a' if tag == 'phase1' else 'b') * 64,
                'gateway': 'sha256:' + {'phase1': 'c', 'phase2': 'd', 'origin-hotfix': 'e', 'candidate-gateway': 'f'}[gateway] * 64}

    def inventory(self, tag, gateway_release=None):
        if self.other_runtime or not self.running or self.current != tag or self.current_gateway != (gateway_release or tag):
            raise release.ReleaseError('Synthetic inventory refuses another runtime or inactive service.')

    def stop(self):
        self.events.append('stop-owner-gateway')
        self.running = False

    def start_previous(self):
        self.events.append('resume-original-services')
        self.running = True

    def daemon_reload(self):
        self.events.append('daemon-reload')

    def activate(self, tag, script, gateway_release=None):
        self.events.append('activate:' + tag)
        self.events.append('gateway:' + (gateway_release or tag))
        self.assert_only_candidate_script(script)
        if tag == 'phase2':
            self.current = tag
            self.current_gateway = gateway_release or tag
            self.running = True
            self.late_child = True
            write(self.root / 'profile/phase2-only.json', '{"synthetic":"phase2"}')
            write(self.root / 'gateway-state/sessions.json', '{"version":2,"revoked":"new"}')
            users = json.loads((self.root / 'accounts/users.json').read_text())
            users['users'][0]['sessionVersion'] = 2
            write(self.root / 'accounts/users.json', json.dumps(users))
            write(self.root / 'current-release.txt', tag + '\n')
            if self.fail_group:
                raise release.UnsafeActivationGroup('Synthetic late child could not be stopped.')
            self.late_child = False
            self.events.append('activation-group-stopped')
            if self.fail_new:
                raise release.ReleaseError('Synthetic new activation failure.')
        else:
            if self.late_child:
                raise AssertionError('A late child survived profile restoration.')
            if 'profile-restored' not in self.events:
                raise AssertionError('An old writer started before profile restore.')
            if (self.root / 'profile/phase2-only.json').exists():
                raise AssertionError('The previous writer saw the phase2 profile.')
            if (self.root / 'deploy/mount-config.yaml').read_text() != 'old-profile-only\n':
                raise AssertionError('The previous writer saw phase2 mount operations.')
            if self.fail_old:
                raise release.ReleaseError('Synthetic old activation failure.')
            self.current = tag
            self.current_gateway = gateway_release or tag
            self.running = True
            write(self.root / 'current-release.txt', tag + '\n')

    def assert_only_candidate_script(self, script):
        if script != self.root / 'releases/phase2/deploy/activate.sh':
            raise AssertionError('Activation did not retain the immutable candidate script.')

    def verify(self, tag, candidate, expected, gateway_release=None):
        self.events.append('verify-candidate')
        self.inventory(tag, gateway_release)
        if self.fail_verify:
            raise release.ReleaseError('Synthetic SSR or public verification failure.')


class TransactionTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='lh-profile-transaction-')
        self.root = Path(self.temporary.name).resolve()
        self.events = []
        self.units = self.root / 'system-units'
        self.units.mkdir()
        write(self.root / 'profile/data/chats/course.json', '{"id":"synthetic-course","messages":[]}')
        write(self.root / 'profile/auth.json', '{"syntheticCredential":"never-print"}')
        write(self.root / 'deploy/mount-config.yaml', 'old-profile-only\n', 0o644)
        write(self.root / 'deploy/activate.sh', '# synthetic old operations\n', 0o644)
        write(self.root / 'deploy/users/owner.env', 'PRIVATE_DESCRIPTOR_PRESERVED\n')
        write(self.root / 'deploy/user-hosts/owner.conf', 'PRESERVE_VHOST\n', 0o644)
        for name in release.UNITS:
            write(self.units / name, 'OLD_' + name + '\n', 0o644)
            write(self.root / 'releases/phase2/deploy' / name, 'NEW_' + name + '\n', 0o644)
        write(self.root / 'releases/phase2/deploy/activate.sh', '# synthetic new operations\n', 0o644)
        write(self.root / 'releases/phase2/deploy/mount-config.yaml', 'new-profile-and-authority\n', 0o644)
        write(self.root / 'releases/phase2/deploy/new-helper.py', '# synthetic new helper\n', 0o644)
        write(self.root / 'releases/phase2/public/learning-sw.js', '// synthetic worker\n', 0o644)
        write(self.root / 'current-release.txt', 'phase1\n')
        write(self.root / 'gateway-state/sessions.json', '{"version":1}')
        write(self.root / 'accounts/users.json', json.dumps({'version': 1, 'users': [
            {'id': 'owner', 'username': 'mmr', 'passwordHash': HASH, 'enabled': True,
             'sessionVersion': 1, 'upstreamPort': 4109},
            {'id': 'disabled-user', 'username': 'disabled-user', 'passwordHash': HASH,
             'enabled': False, 'sessionVersion': 1, 'upstreamPort': 4200}]}))
        (self.root / 'private').mkdir(mode=0o700)
        self.before_profile = release.tree_manifest(self.root / 'profile')
        self.before_ops = release.tree_manifest(self.root / 'deploy', skip=release.PRESERVED)
        self.controller = FakeController(self.root, self.events)
        self.lock_inode = None
        self.lock_checks = 0
        self.transaction = release.Transaction(self.root, 'phase2', self.controller,
            units_directory=self.units, ops_owner=(os.getuid(), os.getgid()),
            unit_owner=(os.getuid(), os.getgid()), emit=self.observe)

    def tearDown(self):
        self.temporary.cleanup()

    def observe(self, event):
        phase = event['phase']
        self.events.append(phase)
        lock = self.root / 'accounts/users.json.lock'
        current = lock.stat().st_ino
        if self.lock_inode is None:
            self.lock_inode = current
        self.assertEqual(current, self.lock_inode)
        self.assertEqual(lock.stat().st_mode & 0o777, 0o600)
        if NODE:
            result = subprocess.run([NODE, str(REPO / 'gateway/cli.mjs'), 'disable',
                '--file', str(self.root / 'accounts/users.json'), '--id', 'owner'],
                capture_output=True, text=True, timeout=10)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('being modified', result.stderr)
            self.assertNotIn('never-print', result.stdout + result.stderr)
            self.lock_checks += 1
        if phase == 'profile-restored':
            self.assertFalse(self.controller.late_child)
            self.assertEqual(release.tree_manifest(self.root / 'profile'), self.before_profile)

    def point(self):
        paths = list((self.root / 'private/upgrade-points').iterdir())
        self.assertEqual(len(paths), 1)
        return paths[0]

    def assert_rollback(self):
        self.assertEqual(self.controller.current, 'phase1')
        self.assertTrue(self.controller.running)
        self.assertEqual(release.tree_manifest(self.root / 'profile'), self.before_profile)
        self.assertEqual(release.tree_manifest(self.root / 'deploy', skip=release.PRESERVED), self.before_ops)
        self.assertEqual((self.root / 'deploy/users/owner.env').read_text(), 'PRIVATE_DESCRIPTOR_PRESERVED\n')
        self.assertEqual((self.root / 'deploy/user-hosts/owner.conf').read_text(), 'PRESERVE_VHOST\n')
        self.assertTrue((self.point() / 'phase2-profile/phase2-only.json').is_file())
        self.assertEqual(self.point().stat().st_mode & 0o777, 0o700)
        manifest = json.loads((self.point() / 'manifest.json').read_text())
        self.assertEqual(manifest['phase'], 'rolled-back')
        self.assertTrue(manifest['profileRestored'])
        self.assertEqual(manifest['previousRelease'], 'phase1')
        self.assertEqual((self.point() / 'manifest.json').stat().st_mode & 0o777, 0o600)
        self.assertEqual(json.loads((self.root / 'accounts/users.json').read_text())['users'][0]['sessionVersion'], 2)
        self.assertEqual(json.loads((self.root / 'gateway-state/sessions.json').read_text())['revoked'], 'new')
        self.assertFalse((self.root / 'accounts/users.json.lock').exists())
        self.assertLess(self.events.index('profile-restored'), self.events.index('activate:phase1'))
        self.assertLess(self.events.index('previous-ops-restored'), self.events.index('activate:phase1'))
        self.assertNotIn('resume-original-services', self.events)
        if NODE:
            self.assertGreaterEqual(self.lock_checks, 8)

    def test_commit_keeps_phase2_and_private_point(self):
        def verdict():
            self.observe({'phase': 'external-verification'})
            return 'commit'
        result = self.transaction.run(verdict)
        self.assertEqual(result['status'], 'committed')
        self.assertTrue((self.root / 'profile/phase2-only.json').exists())
        self.assertEqual(release.tree_manifest(self.point() / 'profile'), self.before_profile)
        self.assertNotIn('activate:phase1', self.events)
        self.assertFalse((self.root / 'accounts/users.json.lock').exists())
        self.assertEqual((self.root / 'deploy/users/owner.env').read_text(), 'PRIVATE_DESCRIPTOR_PRESERVED\n')

    def independent_gateway(self, candidate='origin-hotfix'):
        self.controller.current_gateway = 'origin-hotfix'
        self.transaction = release.Transaction(self.root, 'phase2', self.controller,
            units_directory=self.units, ops_owner=(os.getuid(), os.getgid()),
            unit_owner=(os.getuid(), os.getgid()), emit=self.observe,
            gateway_release=candidate)

    def test_independent_gateway_commit_preserves_actual_hotfix_and_private_point(self):
        self.independent_gateway()
        result = self.transaction.run(lambda: 'commit')
        self.assertEqual(result['status'], 'committed')
        self.assertEqual(self.controller.current_gateway, 'origin-hotfix')
        manifest = json.loads((self.point() / 'manifest.json').read_text())
        self.assertEqual(manifest['previousGatewayRelease'], 'origin-hotfix')
        self.assertEqual(manifest['candidateGatewayRelease'], 'origin-hotfix')
        self.assertEqual(manifest['previousImages']['gateway'], 'sha256:' + 'e' * 64)
        self.assertEqual(manifest['candidateImages']['gateway'], 'sha256:' + 'e' * 64)
        self.assertEqual(release.tree_manifest(self.point() / 'profile'), self.before_profile)
        self.assertEqual([e for e in self.events if e.startswith('gateway:')], ['gateway:origin-hotfix'])

    def test_independent_gateway_failure_restores_profile_before_previous_hotfix_writer(self):
        for index, failure in enumerate(('fail_new', 'fail_verify', 'verdict')):
            with self.subTest(failure=failure):
                if index:
                    self.tearDown()
                    self.setUp()
                self.independent_gateway()
                if failure != 'verdict':
                    setattr(self.controller, failure, True)
                with self.assertRaises(release.ReleaseError):
                    self.transaction.run(lambda: 'rollback')
                self.assert_rollback()
                self.assertEqual(self.controller.current_gateway, 'origin-hotfix')
                self.assertEqual([e for e in self.events if e.startswith('gateway:')],
                                 ['gateway:origin-hotfix', 'gateway:origin-hotfix'])

    def test_independent_gateway_rollback_restores_actual_previous_not_candidate_gateway(self):
        self.independent_gateway('candidate-gateway')
        self.controller.fail_verify = True
        with self.assertRaises(release.ReleaseError):
            self.transaction.run(lambda: 'commit')
        self.assert_rollback()
        self.assertEqual(self.controller.current_gateway, 'origin-hotfix')
        self.assertEqual([e for e in self.events if e.startswith('gateway:')],
                         ['gateway:candidate-gateway', 'gateway:origin-hotfix'])

    def test_default_does_not_accept_independent_gateway_implicitly(self):
        self.controller.current_gateway = 'origin-hotfix'
        with self.assertRaises(release.ReleaseError):
            self.transaction.run(lambda: 'commit')
        self.assertEqual(self.events, [])
        self.assertTrue(self.controller.running)
        self.assertEqual(release.tree_manifest(self.root / 'profile'), self.before_profile)

    def test_rejected_verdict_restores_before_old_writer(self):
        with self.assertRaises(release.ReleaseError):
            self.transaction.run(lambda: 'rollback')
        self.assert_rollback()

    def test_activation_and_ssr_failures_restore_before_old_writer(self):
        for attribute in ('fail_new', 'fail_verify'):
            with self.subTest(attribute=attribute):
                if attribute == 'fail_verify':
                    self.tearDown()
                    self.setUp()
                setattr(self.controller, attribute, True)
                with self.assertRaises(release.ReleaseError):
                    self.transaction.run(lambda: self.fail('No verdict on failed verification.'))
                self.assert_rollback()

    def test_eof_timeout_and_signal_verdict_errors_restore(self):
        for index, kind in enumerate(('EOF', 'timeout', 'signal')):
            with self.subTest(kind=kind):
                if index:
                    self.tearDown()
                    self.setUp()
                def verdict():
                    raise release.ReleaseInterrupted('Synthetic ' + kind)
                with self.assertRaises(release.ReleaseError):
                    self.transaction.run(verdict)
                self.assert_rollback()

    def test_other_enabled_account_or_active_runtime_refused_without_changes(self):
        users = json.loads((self.root / 'accounts/users.json').read_text())
        users['users'][1]['enabled'] = True
        write(self.root / 'accounts/users.json', json.dumps(users))
        with self.assertRaises(release.ReleaseError):
            self.transaction.run(lambda: 'commit')
        self.assertEqual(self.events, [])
        self.assertEqual(release.tree_manifest(self.root / 'profile'), self.before_profile)
        users['users'][1]['enabled'] = False
        write(self.root / 'accounts/users.json', json.dumps(users))
        self.controller.other_runtime = True
        with self.assertRaises(release.ReleaseError):
            self.transaction.run(lambda: 'commit')
        self.assertEqual(self.events, [])

    def test_profile_link_refused_and_only_original_services_resume(self):
        (self.root / 'profile/unsafe').symlink_to(self.root / 'accounts/users.json')
        with self.assertRaises(release.ReleaseError):
            self.transaction.run(lambda: 'commit')
        self.assertIn('resume-original-services', self.events)
        self.assertNotIn('activate:phase2', self.events)
        self.assertFalse((self.root / 'accounts/users.json.lock').exists())

    def test_uncertain_child_or_failed_rollback_retains_lock_and_stops_owner(self):
        self.controller.fail_group = True
        with self.assertRaises(release.UnsafeActivationGroup):
            self.transaction.run(lambda: 'commit')
        self.assertNotIn('profile-restored', self.events)
        self.assertNotIn('activate:phase1', self.events)
        self.assertFalse(self.controller.running)
        self.assertTrue((self.root / 'accounts/users.json.lock').exists())


class VerdictTests(unittest.TestCase):
    def verdict(self, payload, timeout=0.05):
        read_fd, write_fd = os.pipe()
        try:
            if payload is not None:
                os.write(write_fd, payload)
                os.close(write_fd)
                write_fd = None
            with os.fdopen(read_fd, 'rb') as stream:
                return release.read_verdict(timeout, stream)
        finally:
            if write_fd is not None:
                os.close(write_fd)

    def test_exact_commit_and_rollback(self):
        self.assertEqual(self.verdict(b'commit\n'), 'commit')
        self.assertEqual(self.verdict(b'rollback\r\n'), 'rollback')

    def test_eof_partial_timeout_and_unexpected_commands(self):
        for payload in (b'', b'commit; rm -rf anything\n', b'commit\nrollback\n', b'commit'):
            with self.assertRaises(release.ReleaseError):
                self.verdict(payload)
        with self.assertRaises(release.ReleaseError):
            self.verdict(None)


class RunnerTests(unittest.TestCase):
    def test_independent_gateway_forwarded_to_contained_activation(self):
        events = []
        def runner(args, **_):
            events.append(args)
            stdout = b'LoadState=not-found\nActiveState=inactive\nControlGroup=\n' if args[:2] == ['systemctl', 'show'] else b''
            return subprocess.CompletedProcess(args, 0, stdout)
        controller = release.SystemController(Path('/synthetic'), runner=runner,
            actor_record=types.SimpleNamespace(pw_name='mmr', pw_uid=1000))
        controller.activate('phase2', Path('/synthetic/releases/phase2/deploy/activate.sh'),
                            gateway_release='origin-hotfix')
        self.assertEqual(events[0][-3:], ['--defer-rollback', '--gateway-release', 'origin-hotfix'])
        self.assertIn('--property=KillMode=control-group', events[0])
        self.assertEqual(events[1][:2], ['systemctl', 'stop'])

    def test_late_child_group_stopped_before_activation_error_returns(self):
        events = []
        alive = {'child': False}
        def runner(args, **_):
            events.append(args)
            if args[0] == 'systemd-run':
                alive['child'] = True
                raise subprocess.TimeoutExpired(args, 270)
            if args[:2] == ['systemctl', 'stop']:
                alive['child'] = False
                return subprocess.CompletedProcess(args, 0)
            if args[:2] == ['systemctl', 'show']:
                self.assertFalse(alive['child'])
                return subprocess.CompletedProcess(args, 0, b'LoadState=not-found\nActiveState=inactive\nControlGroup=\n')
            self.fail('Unexpected runner command.')
        controller = release.SystemController(Path('/synthetic'), runner=runner,
            actor_record=types.SimpleNamespace(pw_name='mmr', pw_uid=1000))
        with self.assertRaises(subprocess.TimeoutExpired):
            controller.activate('phase2', Path('/synthetic/releases/phase2/deploy/activate.sh'))
        self.assertFalse(alive['child'])
        self.assertEqual(len(events), 3)
        self.assertIn('--property=KillMode=control-group', events[0])
        self.assertIn('--property=User=mmr', events[0])
        self.assertIn('--defer-rollback', events[0])


class IndependentInventoryTests(unittest.TestCase):
    def setUp(self):
        self.root = Path('/synthetic')
        self.gateway = {
            'Name': '/learnharness-account-gateway', 'Image': 'sha256:' + 'e' * 64,
            'Config': {'Image': 'learnharness-gateway:origin-hotfix',
                       'Labels': {'learnharness.gateway': 'accounts', 'learnharness.release': 'origin-hotfix'}},
            'HostConfig': {'RestartPolicy': {'Name': 'no'}},
            'State': {'Running': True, 'Health': {'Status': 'healthy'}},
            'Mounts': [{'Destination': '/accounts', 'Source': '/synthetic/accounts', 'RW': False, 'Type': 'bind'},
                       {'Destination': '/state', 'Source': '/synthetic/gateway-state', 'RW': True, 'Type': 'bind'}]}
        self.owner = {
            'Name': '/learnharness-user-owner', 'Image': 'sha256:' + 'a' * 64,
            'Config': {'Image': 'learnharness-personal:phase1', 'Labels': {'learnharness.user': 'owner'}},
            'HostConfig': {'RestartPolicy': {'Name': 'no'}},
            'State': {'Running': True, 'Health': {'Status': 'healthy'}},
            'Mounts': [{'Destination': '/profile', 'Source': '/synthetic/profile', 'RW': True, 'Type': 'bind'},
                       {'Destination': '/account-status', 'Source': '/synthetic/gateway-state/account-status/owner',
                        'RW': False, 'Type': 'bind'}]}
        self.events = []
        self.controller = release.SystemController(self.root, runner=self.runner,
            actor_record=types.SimpleNamespace(pw_name='mmr', pw_uid=1000))

    def runner(self, args, **_):
        self.events.append(args)
        if args[:2] == ['docker', 'ps']:
            data = b'learnharness-user-owner\n'
        elif args[:3] == ['docker', 'image', 'inspect']:
            value = {'learnharness-personal:phase1': 'a', 'learnharness-gateway:phase1': 'c',
                     'learnharness-gateway:origin-hotfix': 'e'}[args[3]]
            data = json.dumps([{'Id': 'sha256:' + value * 64}]).encode()
        elif args[:2] == ['docker', 'inspect']:
            data = json.dumps([self.gateway] if args[2:] == ['learnharness-account-gateway']
                              else [self.owner, self.gateway]).encode()
        elif args[:2] == ['systemctl', 'is-active']:
            data = b'active\n'
        elif args[:2] == ['systemctl', 'is-enabled']:
            data = b'enabled\n'
        else:
            self.fail('Unexpected administrative command in inventory fixture.')
        return subprocess.CompletedProcess(args, 0, data)

    def test_inventory_accepts_hotfix_only_when_explicit(self):
        self.assertEqual(self.controller.gateway_release(), 'origin-hotfix')
        self.controller.inventory('phase1', gateway_release='origin-hotfix')
        with self.assertRaises(release.ReleaseError):
            self.controller.inventory('phase1')

    def test_gateway_reference_label_or_ownership_mismatch_refused(self):
        for field, value in (('Image', 'untrusted:origin-hotfix'), ('learnharness.release', 'other'),
                             ('learnharness.gateway', 'unowned')):
            with self.subTest(field=field):
                config = self.gateway['Config']
                target = config if field == 'Image' else config['Labels']
                old = target[field]
                target[field] = value
                with self.assertRaises(release.ReleaseError):
                    self.controller.gateway_release()
                target[field] = old

    def test_independent_inventory_refuses_retagged_image_and_extra_private_mount(self):
        self.gateway['Image'] = 'sha256:' + 'f' * 64
        with self.assertRaises(release.ReleaseError):
            self.controller.inventory('phase1', gateway_release='origin-hotfix')
        self.gateway['Image'] = 'sha256:' + 'e' * 64
        self.gateway['Mounts'].append({'Destination': '/other-profile', 'Source': '/synthetic/profiles/other',
                                      'RW': True, 'Type': 'bind'})
        with self.assertRaises(release.ReleaseError):
            self.controller.inventory('phase1', gateway_release='origin-hotfix')


class ActivationOptionTests(unittest.TestCase):
    def independent_fixture(self, root, *, fail_candidate=False, invalid_gateway=False):
        write(root / 'accounts/users.json', json.dumps({'users': [{'id': 'owner', 'enabled': True, 'upstreamPort': 4109}]}))
        write(root / 'current-release.txt', 'phase1\n')
        write(root / 'gateway-tag', 'origin-hotfix\n')
        write(root / 'events', '')
        write(root / 'deploy/user-runtime.sh', '#!/bin/sh\nprintf "runtime:%s\\n" "$3" >> "$LH_TEST_ROOT/events"\n', 0o700)
        source = (REPO / 'deploy/activate.sh').read_text().replace('cd /var/www/learnharness', 'cd "$LH_TEST_ROOT"')
        write(root / 'deploy/activate.sh', source, 0o700)
        binary = root / 'bin'
        binary.mkdir()
        write(binary / 'docker', '''#!/usr/bin/env python3
import os,pathlib,sys
root=pathlib.Path(os.environ['LH_TEST_ROOT']);args=sys.argv[1:]
if args[:2]==['image','inspect']:sys.exit(0)
if args[0]=='compose':
 tag=os.environ['LH_RELEASE'];(root/'gateway-tag').write_text(tag+'\\n')
 with (root/'events').open('a') as f:f.write('gateway:'+tag+'\\n')
elif args[0]=='inspect':
 tag=(root/'gateway-tag').read_text().strip();fmt=args[args.index('--format')+1]
 if 'State.Health' in fmt:print('unhealthy' if os.environ.get('FAIL_CANDIDATE') and tag=='candidate-gateway' else 'healthy')
 elif 'learnharness.release' in fmt:print(tag)
 elif fmt=='{{.Config.Image}}':print('untrusted:'+tag if os.environ.get('INVALID_GATEWAY') else 'learnharness-gateway:'+tag)
 elif 'learnharness.gateway' in fmt:print('accounts')
 else:sys.exit(1)
else:sys.exit(1)
''', 0o700)
        write(binary / 'systemctl', '#!/bin/sh\n[ "$1" != show ] || echo loaded\nexit 0\n', 0o700)
        for name in ('flock', 'sleep'):
            write(binary / name, '#!/bin/sh\nexit 0\n', 0o700)
        write(binary / 'sudo', '#!/bin/sh\nshift\nexec "$@"\n', 0o700)
        env = {**os.environ, 'PATH': str(binary) + ':' + os.environ['PATH'], 'LH_TEST_ROOT': str(root)}
        if fail_candidate:
            env['FAIL_CANDIDATE'] = '1'
        if invalid_gateway:
            env['INVALID_GATEWAY'] = '1'
        return env

    def test_explicit_gateway_success_uses_hotfix_with_new_app(self):
        with tempfile.TemporaryDirectory(prefix='lh-independent-gateway-') as directory:
            root = Path(directory)
            env = self.independent_fixture(root)
            result = subprocess.run(['sh', str(root / 'deploy/activate.sh'), 'phase2', '--gateway-release', 'origin-hotfix'],
                                    env=env, capture_output=True, text=True, timeout=15)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual((root / 'events').read_text().splitlines(), ['runtime:phase2', 'gateway:origin-hotfix'])
            self.assertEqual((root / 'current-release.txt').read_text(), 'phase2\n')

    def test_explicit_gateway_standard_failure_restores_actual_previous_hotfix(self):
        with tempfile.TemporaryDirectory(prefix='lh-independent-gateway-') as directory:
            root = Path(directory)
            env = self.independent_fixture(root, fail_candidate=True)
            result = subprocess.run(['sh', str(root / 'deploy/activate.sh'), 'phase2', '--gateway-release', 'candidate-gateway'],
                                    env=env, capture_output=True, text=True, timeout=15)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual((root / 'events').read_text().splitlines(),
                             ['runtime:phase2', 'gateway:candidate-gateway', 'runtime:phase1', 'gateway:origin-hotfix'])
            self.assertEqual((root / 'current-release.txt').read_text(), 'phase1\n')

    def test_explicit_gateway_deferred_failure_never_starts_previous_writers(self):
        with tempfile.TemporaryDirectory(prefix='lh-independent-gateway-') as directory:
            root = Path(directory)
            env = self.independent_fixture(root, fail_candidate=True)
            result = subprocess.run(['sh', str(root / 'deploy/activate.sh'), 'phase2', '--defer-rollback',
                                     '--gateway-release', 'candidate-gateway'], env=env, capture_output=True, text=True, timeout=15)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual((root / 'events').read_text().splitlines(), ['runtime:phase2', 'gateway:candidate-gateway'])
            self.assertEqual((root / 'current-release.txt').read_text(), 'phase1\n')

    def test_explicit_gateway_invalid_current_reference_fails_before_writers(self):
        with tempfile.TemporaryDirectory(prefix='lh-independent-gateway-') as directory:
            root = Path(directory)
            env = self.independent_fixture(root, invalid_gateway=True)
            result = subprocess.run(['sh', str(root / 'deploy/activate.sh'), 'phase2', '--gateway-release', 'origin-hotfix'],
                                    env=env, capture_output=True, text=True, timeout=15)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual((root / 'events').read_text(), '')

    def test_invalid_or_duplicate_gateway_option_fails_before_writers(self):
        with tempfile.TemporaryDirectory(prefix='lh-independent-gateway-') as directory:
            root = Path(directory)
            env = self.independent_fixture(root)
            for options in (['--gateway-release'], ['--gateway-release', '../other'],
                            ['--gateway-release', 'x' * 121],
                            ['--gateway-release', 'origin-hotfix', '--gateway-release', 'other'],
                            ['--defer-rollback', '--defer-rollback']):
                with self.subTest(options=options):
                    result = subprocess.run(['sh', str(root / 'deploy/activate.sh'), 'phase2', *options],
                                            env=env, capture_output=True, text=True, timeout=15)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertEqual((root / 'events').read_text(), '')
                    self.assertEqual((root / 'current-release.txt').read_text(), 'phase1\n')

    def test_standard_rollback_preserved_and_deferred_mode_never_starts_old(self):
        with tempfile.TemporaryDirectory(prefix='lh-activate-option-') as directory:
            root = Path(directory)
            write(root / 'accounts/users.json', json.dumps({'users': [{'id': 'owner', 'enabled': True, 'upstreamPort': 4109}]}))
            write(root / 'deploy/user-runtime.sh', '#!/bin/sh\nprintf "%s\\n" "$3" >> "$LH_TEST_ROOT/events"\n[ "$3" != phase2 ]\n', 0o700)
            source = (REPO / 'deploy/activate.sh').read_text().replace('cd /var/www/learnharness', 'cd "$LH_TEST_ROOT"')
            write(root / 'deploy/activate.sh', source, 0o700)
            binary = root / 'bin'
            binary.mkdir()
            for name in ('docker', 'systemctl', 'flock'):
                body = '#!/bin/sh\n'
                if name == 'systemctl':
                    body += '[ "$1" != show ] || echo loaded\n'
                elif name == 'docker':
                    body += '[ "$1" != inspect ] || echo healthy\n'
                body += 'exit 0\n'
                write(binary / name, body, 0o700)
            write(binary / 'sudo', '#!/bin/sh\nshift\nexec "$@"\n', 0o700)
            env = {**os.environ, 'PATH': str(binary) + ':' + os.environ['PATH'], 'LH_TEST_ROOT': str(root)}
            for option, expected in (([], ['phase2', 'phase1']), (['--defer-rollback'], ['phase2'])):
                write(root / 'current-release.txt', 'phase1\n')
                write(root / 'events', '')
                result = subprocess.run(['sh', str(root / 'deploy/activate.sh'), 'phase2', *option],
                    env=env, capture_output=True, text=True, timeout=15)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual((root / 'events').read_text().splitlines(), expected)
                self.assertEqual((root / 'current-release.txt').read_text(), 'phase1\n')


if __name__ == '__main__':
    unittest.main(verbosity=2)
