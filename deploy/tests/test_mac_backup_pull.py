"""Ciphertext fixtures only. No real SSH, LaunchAgent or production archive."""
from copy import deepcopy
import datetime as dt
import hashlib
import importlib.util
import io
import json
import multiprocessing
import os
from pathlib import Path
import plistlib
import shlex
import signal
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

SPEC = importlib.util.spec_from_file_location('mac_backup_pull', Path(__file__).parents[1] / 'mac-backup-pull.py')
pull = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = pull
SPEC.loader.exec_module(pull)


def ciphertext(number):
    return b'\x85\x01\x00synthetic opaque encrypted fixture ' + str(number).encode()


def record(number, day=None):
    day = day or number
    name = 'learnharness-202601%02dT120000Z-%032x.tar.zst.gpg' % (day, number)
    data = ciphertext(number)
    return {'version': 1, 'archive': name, 'created': '2026-01-%02dT12:00:00+00:00' % day,
            'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data), 'release': 'synthetic-fixture'}


class FakeTransport:
    def __init__(self, records):
        self.records = records
        self.calls = []
        self.payloads = {r['archive']: ciphertext(int(r['archive'].split('-')[2].split('.')[0], 16)) for r in records}
        self.fail = None
        self.on_download = None

    def list(self, timeout):
        self.calls.append(('list', timeout))
        if self.fail == 'list': raise pull.PullError('REMOTE_UNAVAILABLE')
        return deepcopy(self.records)

    def download(self, name, output, size, timeout):
        self.calls.append(('download', name))
        if self.on_download: self.on_download(name)
        output.write(self.payloads[name][:3])
        if self.fail == name: raise pull.PullError('REMOTE_UNAVAILABLE')
        output.write(self.payloads[name][3:])
        return len(self.payloads[name])


class FakeProcess:
    def __init__(self, body, code=0):
        self.stdout = io.BytesIO(body)
        self.code = code
        self.killed = False
    def wait(self, **kwargs): return self.code
    def kill(self): self.killed = True


def interrupted_sync_child(config, value, payload, connection):
    class BlockingTransport:
        def list(self, timeout): return [value]
        def download(self, name, output, size, timeout):
            output.write(payload[:len(payload)//2]); output.flush()
            connection.send(True)
            signal.pause()
            raise AssertionError('The fixture must be interrupted')
    try: pull.sync(config, BlockingTransport())
    except pull.PullError as error: connection.send(error.code)


class MacPullTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='lh-mac-pull-')
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name).resolve()
        self.destination = self.base / 'ciphertexts'; self.destination.mkdir(mode=0o700)
        self.settings = dict(version=1, remoteDirectory='/var/www/learnharness/backups', remoteReadMode='user', destination=str(self.destination), keepDaily=1, keepWeekly=0, maxBytes=1024*1024, minFreeBytes=0, timeoutSeconds=30)
        self.config = pull.Config.parse(self.settings)
        self.config_file = self.base / '.env.mac-pull.json'
        pull.render_config(self.settings, self.config_file)

    def local(self, value):
        data = ciphertext(int(value['archive'].split('-')[2].split('.')[0], 16))
        pull.new_private_file(self.destination / value['archive'], data)
        pull.new_private_file(self.destination / (value['archive'] + '.json'), json.dumps(value).encode())

    def archive_names(self):
        return set(pull.local_pairs(self.config))

    def test_copy_ciphertext_verified_and_idempotent_without_decryption(self):
        value = record(1); remote = FakeTransport([value])
        result = pull.sync(self.config, remote)
        self.assertEqual((result['copied'], result['pruned']), (1, 0))
        archive = self.destination / value['archive']
        self.assertEqual(archive.read_bytes(), ciphertext(1))
        self.assertEqual(archive.stat().st_mode & 0o777, 0o600)
        self.assertEqual((self.destination / (value['archive'] + '.json')).stat().st_mode & 0o777, 0o600)
        result = pull.sync(self.config, remote)
        self.assertEqual((result['copied'], result['existing']), (0, 1))
        self.assertEqual([call[0] for call in remote.calls].count('download'), 1)
        self.assertFalse(list(self.destination.glob('*.part')))

    def test_empty_remote_never_prunes_local_and_keeps_success_timestamp(self):
        for number in (1, 2, 3): self.local(record(number))
        expected = self.archive_names()
        result = pull.sync(self.config, FakeTransport([]))
        self.assertEqual(result['outcome'], 'empty')
        self.assertEqual(self.archive_names(), expected)
        self.assertIsNone(result['lastSuccessAt'])

    def test_partial_network_failure_never_prunes_and_removes_own_draft(self):
        for number in (1, 2): self.local(record(number))
        remote = FakeTransport([record(3), record(4)]); remote.fail = record(3)['archive']
        config = pull.Config.parse({**self.settings, 'keepDaily':2})
        with self.assertRaisesRegex(pull.PullError, 'REMOTE_UNAVAILABLE'): pull.sync(config, remote)
        self.assertTrue({record(1)['archive'], record(2)['archive'], record(4)['archive']}.issubset(self.archive_names()))
        self.assertFalse(list(self.destination.glob('*.part')))
        self.assertEqual(pull.status(self.config)['reasonCode'], 'REMOTE_UNAVAILABLE')

    def start_interrupted_child(self):
        value = record(2)
        payload = b'\x85' + b'opaque-fixture' * 100000
        value['bytes'] = len(payload); value['sha256'] = hashlib.sha256(payload).hexdigest()
        config = pull.Config.parse({**self.settings, 'maxBytes': 2*1024*1024})
        context = multiprocessing.get_context('fork')
        parent, child = context.Pipe()
        process = context.Process(target=interrupted_sync_child, args=(config, value, payload, child)); process.start()
        self.addCleanup(lambda: process.kill() if process.is_alive() else None)
        self.assertTrue(parent.poll(10)); self.assertTrue(parent.recv())
        return config, value, payload, process, parent

    def test_sigkill_draft_recovered_before_quota_and_copy_retried(self):
        self.local(record(1))
        config, value, payload, process, _ = self.start_interrupted_child()
        os.kill(process.pid, signal.SIGKILL); process.join(10)
        self.assertTrue((self.destination/pull.INFLIGHT_NAME).exists())
        self.assertTrue(list(self.destination.glob('*.part')))
        remote = FakeTransport([value]); remote.payloads[value['archive']] = payload
        result = pull.sync(config, remote)
        self.assertEqual(result['copied'], 1)
        self.assertEqual((self.destination/value['archive']).read_bytes(), payload)
        self.assertFalse((self.destination/pull.INFLIGHT_NAME).exists())
        self.assertFalse(list(self.destination.glob('*.part')))

    def test_sigkill_then_empty_remote_discards_only_draft_not_published_archive(self):
        self.local(record(1)); expected = self.archive_names()
        config, _, _, process, _ = self.start_interrupted_child()
        os.kill(process.pid, signal.SIGKILL); process.join(10)
        result = pull.sync(config, FakeTransport([]))
        self.assertEqual(result['outcome'], 'empty')
        self.assertEqual(self.archive_names(), expected)
        self.assertFalse(list(self.destination.glob('*.part')))

    def test_sigterm_cleans_own_draft_and_preserves_existing_archives(self):
        self.local(record(1)); expected = self.archive_names()
        _, _, _, process, connection = self.start_interrupted_child()
        os.kill(process.pid, signal.SIGTERM); process.join(10)
        self.assertEqual(process.exitcode, 0)
        self.assertTrue(connection.poll(5)); self.assertEqual(connection.recv(), 'INTERRUPTED')
        self.assertEqual(self.archive_names(), expected)
        self.assertFalse((self.destination/pull.INFLIGHT_NAME).exists())
        self.assertFalse(list(self.destination.glob('*.part')))

    def test_recovery_after_exclusive_link_keeps_published_archive_and_repairs_sidecar(self):
        value = record(1); draft = self.destination/('.env.mac-backup-part-'+'a'*32+'.part')
        pull.new_private_file(draft,ciphertext(1)); info = draft.stat()
        pull.atomic_private_json(self.destination/pull.INFLIGHT_NAME,dict(version=1,draft=draft.name,dev=info.st_dev,ino=info.st_ino,archive=value['archive']))
        target = self.destination/value['archive']; os.link(draft,target)
        pull.sync(self.config,FakeTransport([]))
        self.assertEqual(target.read_bytes(),ciphertext(1)); self.assertFalse(draft.exists())
        result = pull.sync(self.config,FakeTransport([value]))
        self.assertEqual(result['existing'],1); self.assertEqual(self.archive_names(),{value['archive']})

    def test_recovery_refuses_replaced_draft_without_removing_it(self):
        value = record(1); draft = self.destination/('.env.mac-backup-part-'+'b'*32+'.part')
        pull.new_private_file(draft,b'partial'); info = draft.stat()
        pull.atomic_private_json(self.destination/pull.INFLIGHT_NAME,dict(version=1,draft=draft.name,dev=info.st_dev,ino=info.st_ino,archive=value['archive']))
        replacement=self.destination/'replacement';pull.new_private_file(replacement,b'preserve foreign replacement');os.replace(replacement,draft)
        with self.assertRaisesRegex(pull.PullError,'UNSAFE_DRAFT'):pull.sync(self.config,FakeTransport([]))
        self.assertEqual(draft.read_bytes(),b'preserve foreign replacement')

    def test_checksum_or_plaintext_refused_without_final_publication(self):
        for data in (ciphertext(99), b'plain profile data must never be accepted'):
            remote = FakeTransport([record(1)]); remote.payloads[record(1)['archive']] = data
            with self.assertRaises(pull.PullError): pull.sync(self.config, remote)
            self.assertEqual(self.archive_names(), set())
            self.assertFalse(list(self.destination.glob('*.part')))

    def test_local_conflict_is_preserved_without_overwrite(self):
        old = record(1); self.local(old)
        replacement = deepcopy(old); replacement['sha256'] = '0' * 64
        remote = FakeTransport([replacement])
        with self.assertRaisesRegex(pull.PullError, 'LOCAL_CONFLICT'): pull.sync(self.config, remote)
        self.assertEqual((self.destination / old['archive']).read_bytes(), ciphertext(1))
        self.assertFalse(any(call[0] == 'download' for call in remote.calls))

    def test_publication_race_does_not_overwrite_new_file(self):
        value = record(1); remote = FakeTransport([value])
        target = self.destination / value['archive']
        remote.on_download = lambda name: pull.new_private_file(target, b'preserve raced file')
        with self.assertRaisesRegex(pull.PullError, 'NO_OVERWRITE'): pull.sync(self.config, remote)
        self.assertEqual(target.read_bytes(), b'preserve raced file')
        self.assertFalse((self.destination / (value['archive'] + '.json')).exists())

    def test_local_retention_applies_only_after_nonempty_success(self):
        for number in (1, 2, 3): self.local(record(number))
        unknown = self.destination / 'keep-this-unknown-file'; pull.new_private_file(unknown, b'preserve')
        result = pull.sync(self.config, FakeTransport([record(4)]))
        self.assertEqual(result['pruned'], 3)
        self.assertEqual(self.archive_names(), {record(4)['archive']})
        self.assertEqual(unknown.read_bytes(), b'preserve')

    def test_remote_history_larger_than_local_quota_copies_only_latest_once(self):
        records = [record(number) for number in range(1,12)]
        payload = b'\x85' + b'opaque' * 1400
        for value in records:
            value['bytes'] = len(payload); value['sha256'] = hashlib.sha256(payload).hexdigest()
        remote = FakeTransport(records)
        remote.payloads = {value['archive']:payload for value in records}
        config = pull.Config.parse({**self.settings,'maxBytes':20000})
        first = pull.sync(config, remote)
        self.assertEqual(first['copied'],1)
        self.assertEqual(self.archive_names(),{records[-1]['archive']})
        self.assertEqual([call[1] for call in remote.calls if call[0]=='download'],[records[-1]['archive']])
        second = pull.sync(config, remote)
        self.assertEqual(second['copied'],0)
        self.assertEqual(len([call for call in remote.calls if call[0]=='download']),1)

    def test_quota_or_free_space_fails_before_copy_and_never_deletes(self):
        self.local(record(1)); before = self.archive_names()
        for mutation in ({'maxBytes': 1024}, {'minFreeBytes': 10**30}):
            config = pull.Config.parse({**self.settings, **mutation})
            remote = FakeTransport([record(2)])
            with self.assertRaises(pull.PullError): pull.sync(config, remote)
            self.assertFalse(any(call[0] == 'download' for call in remote.calls))
            self.assertEqual(self.archive_names(), before)

    def test_duplicate_traversal_and_unexpected_metadata_are_refused(self):
        invalid = []
        for change in ({'archive': '../profile/auth.json'}, {'archive': 'learnharness-20261399T120000Z-'+'a'*32+'.tar.zst.gpg'}, {'bytes': True}, {'sha256': 'oops'}, {'release': 'private\ncontent'}, {'created': 'secret'}, {'unrelated': 'field'}):
            invalid.append({**record(1), **change})
        for value in invalid:
            with self.subTest(value=list(value)):
                remote = FakeTransport([]); remote.records = [value]
                with self.assertRaises(pull.PullError): pull.sync(self.config, remote)
        with self.assertRaises(pull.PullError): pull.sync(self.config, FakeTransport([record(1), record(1)]))
        self.assertEqual(self.archive_names(), set())

    def test_symlink_and_hardlink_local_entries_are_not_followed(self):
        outside = self.base / 'outside'; outside.write_bytes(ciphertext(1)); outside.chmod(0o600)
        link = self.destination / record(1)['archive']; link.symlink_to(outside)
        with self.assertRaises(pull.PullError): pull.sync(self.config, FakeTransport([record(1)]))
        link.unlink(); os.link(outside, link)
        with self.assertRaises(pull.PullError): pull.sync(self.config, FakeTransport([record(1)]))
        self.assertEqual(outside.read_bytes(), ciphertext(1))

    def test_status_and_dry_run_are_local_and_write_nothing(self):
        before = set(self.destination.iterdir())
        with mock.patch.object(pull, 'SSHTransport', side_effect=AssertionError('No SSH expected')):
            self.assertEqual(pull.status(self.config)['archives'], 0)
            self.assertFalse(pull.dry_run(self.config)['networkAccess'])
        self.assertEqual(set(self.destination.iterdir()), before)

    def test_status_does_not_echo_tampered_arbitrary_content(self):
        status = {'version':1,'lastAttemptAt':'2026-01-01T00:00:00+00:00','lastSuccessAt':'do not print this private text','outcome':'success','reasonCode':'OK','copied':0,'existing':0,'pruned':0}
        pull.new_private_file(self.destination / pull.STATUS_NAME, json.dumps(status).encode())
        with self.assertRaisesRegex(pull.PullError, 'LOCAL_STATUS_INVALID'): pull.status(self.config)

    def test_config_has_no_policy_defaults_and_rejects_plain_or_example_names(self):
        for key in pull.CONFIG_FIELDS:
            invalid = dict(self.settings); invalid.pop(key)
            with self.assertRaises(pull.PullError): pull.Config.parse(invalid)
        for change in ({'remoteDirectory':'/var/www/learnharness/profile'}, {'remoteDirectory':'/var/www/learnharness/backups/../profile'}, {'remoteReadMode':'guess'}, {'keepDaily':None}, {'keepDaily':0,'keepWeekly':0}, {'timeoutSeconds':601}):
            with self.assertRaises(pull.PullError): pull.Config.parse({**self.settings, **change})
        for name in ('settings.json', '.env.example', '.env.copy.example'):
            with self.assertRaises(pull.PullError): pull.render_config(self.settings, self.base/name)
        self.assertEqual(pull.Config.load(self.config_file), self.config)
        with self.assertRaises(pull.PullError): pull.render_config(self.settings, self.config_file)
        dry = self.base / '.env.new.json'; pull.render_config(self.settings, dry, True); self.assertFalse(dry.exists())

    def test_ssh_fixed_host_flags_sudo_and_literal_remote_path(self):
        config = pull.Config.parse({**self.settings, 'remoteReadMode':'sudo', 'remoteDirectory':"/srv/backup dir/$(touch never);'literal"})
        transport = pull.SSHTransport(config)
        argv = transport.argv('read', record(1)['archive'])
        self.assertEqual(argv[:7], ['/usr/bin/ssh','-p','31292','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes'])
        self.assertEqual(argv[-2], 'mmr@163.172.111.35')
        remote = shlex.split(argv[-1])
        self.assertEqual(remote[:5], ['sudo','-n','/usr/bin/python3','-I','-c'])
        self.assertEqual(remote[-3:], ['read', config.remote_directory, record(1)['archive']])
        with self.assertRaises(pull.PullError): transport.argv('read', '../auth.json')

    def test_fake_ssh_diagnostics_are_discarded_and_output_is_bounded(self):
        calls = []
        def factory(argv, **kwargs):
            calls.append((argv, kwargs)); return FakeProcess(b'[]')
        transport = pull.SSHTransport(self.config, factory)
        self.assertEqual(transport.list(5), [])
        self.assertIs(calls[0][1]['stderr'], subprocess.DEVNULL)
        self.assertIs(calls[0][1]['stdin'], subprocess.DEVNULL)
        failed = pull.SSHTransport(self.config, lambda *a, **k: FakeProcess(b'private SSH diagnostic', 1))
        with self.assertRaisesRegex(pull.PullError, 'REMOTE_UNAVAILABLE'): failed.list(5)
        oversized = pull.SSHTransport(self.config, lambda *a, **k: FakeProcess(b'x' * 20))
        with self.assertRaisesRegex(pull.PullError, 'REMOTE_SIZE_EXCEEDED'): oversized.download(record(1)['archive'], io.BytesIO(), 2, 5)

    def remote_fixture(self, operation, name='-'):
        return subprocess.run([sys.executable,'-I','-c',pull.REMOTE_PROGRAM,operation,str(self.destination),name],stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=10)

    def test_remote_static_helper_only_emits_valid_ciphertexts_and_sidecars(self):
        value = record(1); self.local(value)
        unrelated = self.destination/'auth.json'; unrelated.write_text('never emit this'); unrelated.chmod(0o600)
        listed = self.remote_fixture('list'); self.assertEqual(listed.returncode, 0)
        self.assertEqual(json.loads(listed.stdout), [value]); self.assertNotIn(b'never emit', listed.stdout)
        copied = self.remote_fixture('read', value['archive']); self.assertEqual(copied.stdout, ciphertext(1))
        denied = self.remote_fixture('read', 'auth.json'); self.assertNotEqual(denied.returncode, 0); self.assertEqual(denied.stdout,b'')
        (self.destination/value['archive']).write_bytes(b'plain profile contents')
        denied = self.remote_fixture('read', value['archive']); self.assertNotEqual(denied.returncode,0); self.assertEqual(denied.stdout,b'')

    def test_remote_static_helper_rejects_symlink_sources(self):
        value = record(1); self.local(value)
        archive = self.destination/value['archive']; archive.unlink()
        outside = self.base/'outside'; outside.write_bytes(ciphertext(1)); outside.chmod(0o600); archive.symlink_to(outside)
        self.assertNotEqual(self.remote_fixture('list').returncode, 0)
        self.assertEqual(self.remote_fixture('read',value['archive']).stdout,b'')

    def test_launchagent_is_staging_only_explicit_interval_and_no_activation(self):
        target = self.base/'prepared.plist'; executable = Path(sys.executable).resolve()
        with mock.patch.object(pull.subprocess, 'Popen', side_effect=AssertionError('No process may be launched')):
            result = pull.render_agent(self.config_file,target,executable,1800,interpreter_validator=lambda path:None)
        self.assertFalse(result['activation'])
        value = plistlib.loads(target.read_bytes())
        self.assertEqual(value['StartInterval'],1800); self.assertTrue(value['RunAtLoad']); self.assertNotIn('KeepAlive',value)
        self.assertEqual(value['ProgramArguments'][-3:],['sync','--config',str(self.config_file)])
        self.assertEqual(value['Umask'],0o077);self.assertEqual(target.stat().st_mode&0o777,0o600)
        with self.assertRaises(pull.PullError):pull.render_agent(self.config_file,target,executable,1800)
        for directory in (Path.home()/'Library/LaunchAgents',Path('/Library/LaunchAgents'),Path('/Library/LaunchDaemons'),Path('/System/Library/LaunchAgents')):
            with self.assertRaises(pull.PullError):pull.render_agent(self.config_file,directory/'fixture.plist',executable,1800)
        for interval in (None,0,-1,True,604801):
            with self.assertRaises(pull.PullError):pull.render_agent(self.config_file,self.base/'new.plist',executable,interval)
        dry = self.base/'dry.plist';pull.render_agent(self.config_file,dry,executable,1800,True);self.assertFalse(dry.exists())

    def test_launchagent_rejects_non_python_and_incompatible_interpreter(self):
        target = self.base/'never.plist'
        with self.assertRaisesRegex(pull.PullError,'INVALID_PYTHON'):
            pull.render_agent(self.config_file,target,Path('/bin/echo').resolve(),1800)
        self.assertFalse(target.exists())
        for body in (b'not JSON',json.dumps({'protocol':1,'version':[3,8],'capable':True}).encode(),json.dumps({'protocol':1,'version':[3,14],'capable':False}).encode()):
            runner=lambda *args,**kwargs:subprocess.CompletedProcess(args,0,stdout=body)
            with self.assertRaisesRegex(pull.PullError,'INVALID_PYTHON'):pull.check_python(Path(sys.executable).resolve(),runner)

    def test_cli_refuses_linux_without_network_or_mutation(self):
        with mock.patch.object(pull.sys,'platform','linux'), mock.patch.object(pull,'SSHTransport',side_effect=AssertionError('No SSH')):
            with mock.patch('sys.stdout',new_callable=io.StringIO) as output:
                self.assertEqual(pull.main(['sync','--config',str(self.config_file)]),1)
        self.assertEqual(json.loads(output.getvalue())['reasonCode'],'MAC_ONLY')
        self.assertFalse((self.destination/pull.STATUS_NAME).exists())


if __name__ == '__main__': unittest.main()
