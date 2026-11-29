"""Offline operational regressions: private fixtures, never production services."""
import dataclasses
import base64
import ctypes
import datetime as dt
import hashlib
import importlib.util
import io
import json
import multiprocessing
import os
from pathlib import Path
import shutil
import signal
import subprocess
import struct
import sys
import tarfile
import tempfile
import unittest
from unittest import mock

SPEC = importlib.util.spec_from_file_location('lh_backup', Path(__file__).parents[1] / 'backup.py')
backup = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = backup
SPEC.loader.exec_module(backup)


def fixture_process_identity(pid=None):
    # macOS-only TEST adapter, checked against SDK sys/proc_info.h proc_bsdinfo.
    # Production backup/recovery stays Linux-only; real crypto is never mocked.
    pid = os.getpid() if pid is None else pid
    try: os.kill(pid, 0)
    except ProcessLookupError: return None
    library = ctypes.CDLL('/usr/lib/libproc.dylib', use_errno=True)
    info = ctypes.create_string_buffer(136)
    if library.proc_pidinfo(pid, 3, ctypes.c_uint64(0), info, len(info)) != len(info):
        backup.fail('Cannot prove fixture process identity.')
    seconds, microseconds = struct.unpack_from('QQ', info.raw, 120)
    return {'pid': pid, 'boot': 'macos-test-adapter', 'start': f'{seconds}.{microseconds}'}


class FakeController:
    def __init__(self, root, units=None):
        self.root = root
        self.units = units or [backup.GATEWAY_UNIT, 'learnharness-runtime@disabled.service', 'learnharness-runtime@owner.service']
        self.events = []
        self.fail_stop = None
        self.fail_start = None
        self.external = []
    def inventory(self):
        return self.units[:], [{'unit': unit, 'image': 'learnharness-personal:fixture', 'imageId': 'sha256:' + '0' * 64} for unit in self.units]
    def external_files(self): return self.external
    def validate(self, units):
        if not set(units).issubset(self.units): backup.fail('Unexpected recovery units.')
    def stop(self, unit):
        self.events.append(('stop', unit))
        if self.fail_stop == unit: backup.fail('Synthetic stop failed.')
    def start(self, unit):
        self.events.append(('start', unit))
        if self.fail_start == unit: backup.fail('Synthetic start failed.')
    def healthy(self, unit): self.events.append(('healthy', unit))


def interrupted_child(config, connection):
    # Exercise the real release flock and O_EXCL users lock in a separate process.
    with backup.file_lock(config.root / '.release-update.lock'), backup.users_lock(config.root) as identity, backup.file_lock(config.root / '.deployment.lock'):
        draft = config.destination / ('.learnharness-20260101T000000Z-' + 'a' * 32 + '.tar.zst.gpg.part')
        draft.write_bytes(b'encrypted partial fixture'); draft.chmod(0o600)
        info = draft.stat()
        value = backup.journal(config, [backup.GATEWAY_UNIT, 'learnharness-runtime@owner.service'], identity,
                               {'name': draft.name, 'dev': info.st_dev, 'ino': info.st_ino})
        backup.atomic_json(backup.journal_path(config), value)
        connection.send(True)
        signal.pause()


def interrupted_recover_child(config, connection):
    controller = FakeController(config.root)
    def paused_start(unit):
        connection.send(True)
        signal.pause()
    controller.start = paused_start
    backup.recover(config, controller)


@unittest.skipUnless(shutil.which('gpg') and shutil.which('zstd'), 'GPG and zstd are required for encrypted fixture tests')
class BackupTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.keytemp = tempfile.TemporaryDirectory(prefix='lh-gpg-', dir='/tmp')
        cls.keyroot = Path(cls.keytemp.name).resolve()
        cls.secret_home = cls.keyroot / 'secret'
        cls.public_home = cls.keyroot / 'public'
        for home in (cls.secret_home, cls.public_home): home.mkdir(mode=0o700)
        def gpg(home, args, **kwargs):
            return subprocess.run(['gpg', '--no-options', '--homedir', str(home), '--batch', '--no-tty', *args],
                                  stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=60, check=True, **kwargs).stdout
        gpg(cls.secret_home, ['--pinentry-mode', 'loopback', '--passphrase', '', '--quick-generate-key', 'LearnHarness synthetic backup fixture', 'rsa2048', 'encr', '0'])
        listing = gpg(cls.secret_home, ['--with-colons', '--list-keys']).decode()
        cls.fingerprint = next(line.split(':')[9] for line in listing.splitlines() if line.startswith('fpr:'))
        public = gpg(cls.secret_home, ['--export', cls.fingerprint])
        gpg(cls.public_home, ['--import'], input=public)

    @classmethod
    def tearDownClass(cls):
        for home in (cls.secret_home, cls.public_home):
            subprocess.run(['gpgconf', '--homedir', str(home), '--kill', 'gpg-agent'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        cls.keytemp.cleanup()

    def setUp(self):
        if sys.platform == 'darwin':
            adapter = mock.patch.object(backup, 'process_identity', fixture_process_identity)
            adapter.start(); self.addCleanup(adapter.stop)
        self.temp = tempfile.TemporaryDirectory(prefix='lh-backup-test-', dir='/tmp')
        self.base = Path(self.temp.name).resolve()
        self.root = self.base / 'deployment'; self.root.mkdir(mode=0o700)
        self.destination = self.base / 'encrypted'; self.destination.mkdir(mode=0o700)
        for name in ('profile/data/chats', 'profile/materials/empty', 'profiles/disabled/data', 'accounts', 'gateway-state/account-status/owner', 'private', 'deploy'):
            (self.root / name).mkdir(mode=0o700, parents=True, exist_ok=True)
        self.write('profile/data/chats/course.json', '{"messages":["Synthetic private course"]}')
        self.write('profile/yarn.lock', 'a legitimate user-owned lockfile')
        self.write('profile/.env.synthetic', 'synthetic credential, never real')
        self.write('profiles/disabled/data/settings.json', '{"synthetic":true}')
        encoded = 'scrypt$65536$8$1$' + base64.urlsafe_b64encode(bytes(16)).decode().rstrip('=') + '$' + base64.urlsafe_b64encode(bytes(64)).decode().rstrip('=')
        self.accounts = {'version':1, 'users':[{'id':'owner', 'username':'owner', 'passwordHash':encoded, 'enabled':True, 'sessionVersion':7, 'upstreamPort':4109}, {'id':'disabled', 'username':'disabled', 'passwordHash':encoded, 'enabled':False, 'sessionVersion':11, 'upstreamPort':4200}]}
        self.write('accounts/users.json', json.dumps(self.accounts))
        self.write('gateway-state/sessions.json', '{"version":1,"sessions":[{"synthetic":"revoked"}]}')
        self.write('gateway-state/handoffs.json', '{"version":1,"handoffs":[{"synthetic":"revoked"}]}')
        self.write('gateway-state/account-status/owner/.env.authority.json', '{"ephemeral":true}')
        self.write('private/network-subnets.txt', '172.30.240.0/29\n')
        self.write('private/network-guard-owner', 'learnharness-network-guard-v1\n')
        self.write('deploy/user-compose.yaml', 'synthetic: true\n')
        self.write('current-release.txt', 'fixture-release\n')
        self.settings = dict(root=str(self.root), destination=str(self.destination), recipientFingerprint=self.fingerprint,
                             gnupgHome=str(self.public_home), keepDaily=2, keepWeekly=2, maxBytes=20*1024*1024,
                             minFreeBytes=0, maxRestoreBytes=10*1024*1024, timeoutSeconds=30)
        self.config = backup.Config.parse(self.settings, fixture=True)
        self.controller = FakeController(self.root)

    def tearDown(self): self.temp.cleanup()
    def write(self, name, text):
        path = self.root / name; path.write_text(text); path.chmod(0o600); return path
    def restoring(self): return dataclasses.replace(self.config, gnupg_home=self.secret_home)
    def published(self): return sorted(self.destination.glob('learnharness-*.tar.zst.gpg'))

    def test_encrypted_roundtrip_preserves_data_and_revokes_ephemeral_authority(self):
        result = backup.backup(self.config, self.controller)
        archive = self.destination / result['archive']
        self.assertNotIn(b'Synthetic private course', archive.read_bytes())
        self.assertEqual(archive.stat().st_mode & 0o777, 0o600)
        target = self.base / 'restored'
        report = backup.restore(self.restoring(), archive, target)
        self.assertFalse(report['productionActivated'])
        self.assertEqual(report['accountAuthoritiesRotated'],2)
        restored_accounts=json.loads((target/'accounts/users.json').read_text())
        self.assertEqual([u['sessionVersion'] for u in restored_accounts['users']],[8,12])
        self.assertEqual([u['enabled'] for u in restored_accounts['users']],[True,False])
        self.assertEqual([u['passwordHash'] for u in restored_accounts['users']],[u['passwordHash'] for u in self.accounts['users']])
        self.assertEqual((target / 'profile/data/chats/course.json').read_bytes(), (self.root / 'profile/data/chats/course.json').read_bytes())
        self.assertTrue((target / 'profile/materials/empty').is_dir())
        self.assertTrue((target / 'profile/yarn.lock').is_file())
        self.assertFalse((target / 'accounts/users.json.lock').exists())
        self.assertEqual(json.loads((target / 'gateway-state/sessions.json').read_text()), {'version':1, 'sessions':[]})
        self.assertEqual(json.loads((target / 'gateway-state/handoffs.json').read_text()), {'version':1, 'handoffs':[]})
        self.assertEqual(list((target / 'gateway-state/account-status').iterdir()), [])
        self.assertFalse(backup.journal_path(self.config).exists())
        stopped = [unit for op, unit in self.controller.events if op == 'stop']
        started = [unit for op, unit in self.controller.events if op == 'start']
        self.assertEqual(stopped, self.controller.units)
        self.assertEqual(set(started), set(self.controller.units))
        self.assertEqual(started[-1], backup.GATEWAY_UNIT)

    def test_stop_failure_restarts_only_previously_active_services(self):
        self.controller.fail_stop = 'learnharness-runtime@disabled.service'
        with self.assertRaises(backup.BackupError): backup.backup(self.config, self.controller)
        self.assertEqual({unit for op, unit in self.controller.events if op == 'start'}, set(self.controller.units))
        self.assertEqual(self.published(), [])
        self.assertFalse(backup.journal_path(self.config).exists())
        self.assertFalse((self.root / 'accounts/users.json.lock').exists())

    def test_pipeline_failure_does_not_publish_or_delete_previous_archive(self):
        backup.backup(self.config, self.controller)
        first = self.published()[0]; old = first.read_bytes()
        with mock.patch.object(backup, 'encrypted_archive', side_effect=backup.BackupError('Synthetic pipeline failure.')):
            with self.assertRaises(backup.BackupError): backup.backup(self.config, self.controller)
        self.assertEqual(self.published(), [first]); self.assertEqual(first.read_bytes(), old)
        self.assertFalse(list(self.destination.glob('.*.part')))
        self.assertFalse(backup.journal_path(self.config).exists())

    def test_resume_failure_retains_private_journal_for_recovery(self):
        self.controller.fail_start = backup.GATEWAY_UNIT
        with self.assertRaises(backup.BackupError): backup.backup(self.config, self.controller)
        self.assertTrue(backup.journal_path(self.config).is_file())
        self.assertEqual(self.published(), [])
        # The still-running owner identity deliberately prevents a concurrent recover.
        with self.assertRaisesRegex(backup.BackupError, 'still running'): backup.recover(self.config, self.controller)

    def test_sigkill_leaves_owned_lock_and_recover_resumes_exact_units(self):
        context = multiprocessing.get_context('fork')
        parent, child = context.Pipe()
        process = context.Process(target=interrupted_child, args=(self.config, child)); process.start()
        self.assertTrue(parent.poll(10)); self.assertTrue(parent.recv())
        self.assertTrue((self.root / 'accounts/users.json.lock').exists())
        os.kill(process.pid, signal.SIGKILL); process.join(10)
        result = backup.recover(self.config, self.controller)
        self.assertEqual(result['recovered'], 2)
        self.assertEqual({unit for op, unit in self.controller.events if op == 'start'}, {backup.GATEWAY_UNIT, 'learnharness-runtime@owner.service'})
        self.assertFalse((self.root / 'accounts/users.json.lock').exists())
        self.assertFalse(backup.journal_path(self.config).exists())
        self.assertFalse(list(self.destination.glob('.*.part')))

    def test_recovery_can_itself_be_sigkilled_and_recovered_again(self):
        context=multiprocessing.get_context('fork')
        parent,child=context.Pipe(); process=context.Process(target=interrupted_child,args=(self.config,child));process.start()
        self.assertTrue(parent.poll(10));parent.recv();os.kill(process.pid,signal.SIGKILL);process.join(10)
        inode=(self.root/'accounts/users.json.lock').stat().st_ino
        parent,child=context.Pipe(); recovery=context.Process(target=interrupted_recover_child,args=(self.config,child));recovery.start()
        self.assertTrue(parent.poll(10));parent.recv();os.kill(recovery.pid,signal.SIGKILL);recovery.join(10)
        self.assertEqual((self.root/'accounts/users.json.lock').stat().st_ino,inode)
        self.assertEqual(backup.recover(self.config,self.controller)['recovered'],2)
        self.assertFalse(backup.journal_path(self.config).exists())
        self.assertFalse((self.root/'accounts/users.json.lock').exists())

    def test_post_pause_snapshot_is_checked_again_before_publication(self):
        original=self.controller.stop
        def grow(unit):
            original(unit)
            if unit==backup.GATEWAY_UNIT:self.write('profile/data/grew', 'x'*(11*1024*1024))
        self.controller.stop=grow
        with self.assertRaisesRegex(backup.BackupError,'stable snapshot'):
            backup.backup(self.config,self.controller)
        self.assertEqual(self.published(),[])
        self.assertFalse(backup.journal_path(self.config).exists())
        self.assertEqual({u for op,u in self.controller.events if op=='start'},set(self.controller.units))

    def test_restore_rejects_authority_overflow_and_duplicate_accounts(self):
        for kind in ('overflow','duplicate'):
            accounts=json.loads(json.dumps(self.accounts))
            if kind=='overflow':accounts['users'][0]['sessionVersion']=9007199254740991
            else:accounts['users'][1]['upstreamPort']=4109
            self.write('accounts/users.json',json.dumps(accounts))
            result=backup.backup(self.config,self.controller)
            target=self.base/('restore-'+kind)
            with self.assertRaises(backup.BackupError):backup.restore(self.restoring(),self.destination/result['archive'],target)
            self.assertFalse(target.exists())

    def test_sigterm_restores_previous_services_without_publication(self):
        original=self.controller.stop
        def interrupted_stop(unit):
            original(unit)
            if unit==backup.GATEWAY_UNIT:os.kill(os.getpid(),signal.SIGTERM)
        self.controller.stop=interrupted_stop
        with self.assertRaises(backup.BackupInterrupted):backup.backup(self.config,self.controller)
        self.assertEqual({u for op,u in self.controller.events if op=='start'},set(self.controller.units))
        self.assertFalse(backup.journal_path(self.config).exists())
        self.assertEqual(self.published(),[])

    def test_each_real_pipeline_stage_status_is_required(self):
        real_popen=subprocess.Popen
        for failed in ('zstd','gpg'):
            def factory(args,*a,**kw):
                if args[0]==failed:
                    return real_popen([sys.executable,'-c','import sys; sys.stdin.buffer.read();sys.exit(9)'],*a,**kw)
                return real_popen(args,*a,**kw)
            real_encrypt=backup.encrypted_archive
            def failed_pipeline(*args,**kwargs):
                with mock.patch.object(backup.subprocess,'Popen',side_effect=factory):
                    return real_encrypt(*args,**kwargs)
            with mock.patch.object(backup,'encrypted_archive',side_effect=failed_pipeline):
                with self.assertRaises(backup.BackupError):backup.backup(self.config,self.controller)
            self.assertTrue(any(op=='stop' for op,_ in self.controller.events))
            self.assertEqual(self.published(),[])
            self.assertFalse(backup.journal_path(self.config).exists())

    def test_recover_refuses_a_replaced_users_lock(self):
        value = backup.journal(self.config, [], {'dev': 0, 'ino': 0, 'ctimeNs':0, 'size':0, 'mode':0o600})
        value['owner'] = {'pid': 99999999, 'boot': 'fixture', 'start': 'fixture'}
        backup.atomic_json(backup.journal_path(self.config), value)
        lock = self.write('accounts/users.json.lock', 'another operation')
        with self.assertRaisesRegex(backup.BackupError, 'another operation'): backup.recover(self.config, self.controller)
        self.assertEqual(lock.read_text(), 'another operation')
        self.assertEqual(self.controller.events, [])

    def test_quota_and_free_space_refuse_before_pause_without_deletion(self):
        sentinel = self.destination / 'existing'; sentinel.write_bytes(b'preserve'); sentinel.chmod(0o600)
        for config in (dataclasses.replace(self.config, max_bytes=1024), dataclasses.replace(self.config, min_free_bytes=10**30)):
            with self.assertRaises(backup.BackupError): backup.backup(config, self.controller)
        self.assertEqual(self.controller.events, [])
        self.assertEqual(sentinel.read_bytes(), b'preserve')

    def test_symlinks_and_hardlinks_are_not_followed(self):
        outside = self.base / 'outside'; outside.write_text('not in scope')
        link = self.root / 'profile/link'; link.symlink_to(outside)
        with self.assertRaises(backup.BackupError): backup.backup(self.config, self.controller)
        link.unlink(); os.link(outside, link)
        with self.assertRaises(backup.BackupError): backup.backup(self.config, self.controller)
        self.assertEqual(self.controller.events, [])

    def test_ciphertext_corruption_and_truncation_publish_no_restore_target(self):
        result = backup.backup(self.config, self.controller)
        original = (self.destination / result['archive']).read_bytes()
        for name, data in [('flipped', original[:len(original)//2]+bytes([original[len(original)//2]^1])+original[len(original)//2+1:]), ('truncated', original[:-25])]:
            corrupt = self.base / name; corrupt.write_bytes(data); corrupt.chmod(0o600)
            target = self.base / ('restore-'+name)
            with self.assertRaises(backup.BackupError): backup.restore(self.restoring(), corrupt, target)
            self.assertFalse(target.exists())
        self.assertFalse(list(self.base.glob('.learnharness-restore-*')))

    def encrypted_tar(self, name, entries, manifest):
        payload = io.BytesIO()
        with tarfile.open(fileobj=payload, mode='w') as archive:
            body = json.dumps(manifest).encode(); item=tarfile.TarInfo('manifest.json'); item.size=len(body); archive.addfile(item, io.BytesIO(body))
            for member, body in entries:
                item = tarfile.TarInfo(member); item.size=len(body); archive.addfile(item, io.BytesIO(body))
        compressed = subprocess.run(['zstd','-q','-c'], input=payload.getvalue(), capture_output=True, check=True).stdout
        output = self.base / name
        encrypted = subprocess.run([*backup.gpg_arguments(self.config), '--trust-model','always','--recipient',self.fingerprint,'--encrypt'],input=compressed,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,check=True).stdout
        output.write_bytes(encrypted); output.chmod(0o600); return output

    def test_hostile_archive_paths_and_manifest_checksum_are_rejected(self):
        for member, checksum in [('../escape', hashlib.sha256(b'x').hexdigest()), ('profile/safe', '0'*64)]:
            manifest={'version':1,'created':'2026-01-01T00:00:00+00:00','release':'fixture','images':[], 'directories':[], 'files':{member:{'size':1,'mode':0o600,'sha256':checksum}}}
            archive=self.encrypted_tar('hostile-'+str(len(list(self.base.iterdir()))),[(member,b'x')],manifest)
            target=self.base/('target-'+str(len(list(self.base.iterdir()))))
            with self.assertRaises(backup.BackupError): backup.restore(self.restoring(),archive,target)
            self.assertFalse(target.exists()); self.assertFalse((self.base/'escape').exists())

    def test_restore_never_overwrites_or_targets_live_tree(self):
        result=backup.backup(self.config,self.controller); archive=self.destination/result['archive']
        existing=self.base/'existing'; existing.mkdir(); sentinel=existing/'sentinel';sentinel.write_text('preserve')
        for target in (existing,self.root/'restore',self.destination/'restore',self.secret_home/'restore'):
            with self.assertRaises(backup.BackupError): backup.restore(self.restoring(),archive,target)
        self.assertEqual(sentinel.read_text(),'preserve')

    def test_restore_cli_on_mac_does_not_require_server_paths_to_exist(self):
        result=backup.backup(self.config,self.controller); archive=self.destination/result['archive']
        settings={**self.settings,'root':'/var/www/learnharness','destination':'/var/www/learnharness/backups','gnupgHome':str(self.secret_home)}
        config=self.base/'restore-config.json';config.write_text(json.dumps(settings));config.chmod(0o600)
        target=self.base/'cli-restore'
        result=subprocess.run([sys.executable,str(Path(backup.__file__)),'restore','--config',str(config),'--archive',str(archive),'--target',str(target)],capture_output=True,text=True)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertTrue((target/'profile/yarn.lock').is_file())

    def test_missing_policy_values_and_unsafe_paths_are_rejected(self):
        for mutation in ({'keepDaily':None},{'timeoutSeconds':601},{'destination':str(self.root/'profile')},{'recipientFingerprint':'user@example.invalid'}):
            with self.assertRaises(backup.BackupError): backup.Config.parse({**self.settings,**mutation},fixture=True)
        with self.assertRaises(backup.BackupError): backup.Config.parse(self.settings)

    def test_retention_keeps_selected_days_and_weeks_and_unknown_files(self):
        config=dataclasses.replace(self.config,keep_daily=2,keep_weekly=2)
        paths=[]
        for index,date in enumerate(('2026-01-20','2026-01-19','2026-01-13','2026-01-12','2026-01-05')):
            instant=dt.datetime.fromisoformat(date+'T00:00:00+00:00')
            name='learnharness-'+instant.strftime('%Y%m%dT%H%M%SZ')+'-'+f'{index:032x}'+'.tar.zst.gpg'
            path=self.destination/name;path.write_bytes(b'encrypted synthetic fixture '+bytes([index]));path.chmod(0o600);paths.append(path)
            backup.atomic_json(self.destination/(name+'.json'),{'version':1,'archive':name,'created':instant.isoformat(),'sha256':backup.digest_file(path),'bytes':path.stat().st_size,'release':'fixture'})
        unknown=self.destination/'operator-owned';unknown.write_bytes(b'preserve');unknown.chmod(0o600)
        self.assertEqual(backup.prune(config),2)
        self.assertTrue(all(path.exists() for path in paths[:3]))
        self.assertTrue(all(not path.exists() for path in paths[3:]))
        self.assertEqual(unknown.read_bytes(),b'preserve')

    def test_restore_rejects_symlink_members_and_duplicate_members(self):
        good='profile/link';entry={'size':0,'mode':0o600,'sha256':hashlib.sha256(b'').hexdigest()}
        manifest={'version':1,'created':'2026-01-01T00:00:00+00:00','release':'fixture','images':[],'directories':[],'files':{good:entry}}
        # Construct a valid encrypted payload with an unsupported tar symlink.
        payload=io.BytesIO()
        with tarfile.open(fileobj=payload,mode='w') as stream:
            data=json.dumps(manifest).encode();header=tarfile.TarInfo('manifest.json');header.size=len(data);stream.addfile(header,io.BytesIO(data))
            link=tarfile.TarInfo(good);link.type=tarfile.SYMTYPE;link.linkname='../../outside';stream.addfile(link)
        compressed=subprocess.run(['zstd','-q','-c'],input=payload.getvalue(),capture_output=True,check=True).stdout
        data=subprocess.run([*backup.gpg_arguments(self.config),'--trust-model','always','--recipient',self.fingerprint,'--encrypt'],input=compressed,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,check=True).stdout
        archive=self.base/'symlink.gpg';archive.write_bytes(data);archive.chmod(0o600)
        with self.assertRaises(backup.BackupError):backup.restore(self.restoring(),archive,self.base/'symlink-target')
        duplicate=self.encrypted_tar('duplicate.gpg',[(good,b''),(good,b'')],manifest)
        with self.assertRaises(backup.BackupError):backup.restore(self.restoring(),duplicate,self.base/'duplicate-target')
        self.assertFalse((self.base/'symlink-target').exists());self.assertFalse((self.base/'duplicate-target').exists())

    def recipient_fixture(self, name, *, usage='encr', expired=False, subkey=False):
        secret=self.keyroot/(name+'-secret');public=self.keyroot/(name+'-public')
        for home in (secret,public):
            home.mkdir(mode=0o700)
            self.addCleanup(lambda selected=home:subprocess.run(['gpgconf','--homedir',str(selected),'--kill','gpg-agent'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL))
        def command(home,args,**kwargs):
            return subprocess.run(['gpg','--no-options','--homedir',str(home),'--batch','--no-tty',*args],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=60,check=True,**kwargs).stdout
        fake=['--faked-system-time','20200101T000000'] if expired else []
        command(secret,[*fake,'--pinentry-mode','loopback','--passphrase','','--quick-generate-key','LearnHarness synthetic recipient '+name,'rsa2048',usage,'1d' if expired else '0'])
        listing=command(secret,['--with-colons','--list-keys']).decode()
        fingerprint=next(line.split(':')[9] for line in listing.splitlines() if line.startswith('fpr:'))
        if subkey:
            command(secret,['--pinentry-mode','loopback','--passphrase','','--quick-add-key',fingerprint,'rsa2048','encr','0'])
        command(public,['--import'],input=command(secret,['--export',fingerprint]))
        return dataclasses.replace(self.config,gnupg_home=public,fingerprint=fingerprint),command(public,['--with-colons','--list-keys']).decode()

    def test_expired_real_gpg_recipient_refused_before_any_pause(self):
        config,listing=self.recipient_fixture('expired',expired=True)
        self.assertTrue(any(line.startswith('pub:e:') for line in listing.splitlines()))
        with self.assertRaisesRegex(backup.BackupError,'cannot encrypt before'):
            backup.backup(config,self.controller)
        self.assertEqual(self.controller.events,[])
        self.assertEqual(self.published(),[])
        self.assertFalse(backup.journal_path(config).exists())
        self.assertFalse((self.root/'accounts/users.json.lock').exists())

    def test_sign_only_real_gpg_recipient_refused_before_any_pause(self):
        config,_=self.recipient_fixture('signonly',usage='sign')
        with self.assertRaisesRegex(backup.BackupError,'cannot encrypt before'):
            backup.backup(config,self.controller)
        self.assertEqual(self.controller.events,[])
        self.assertEqual(self.published(),[])

    def test_disabled_real_gpg_recipient_refused_before_any_pause(self):
        config,_=self.recipient_fixture('disabled-recipient')
        subprocess.run([*backup.gpg_arguments(config),'--command-fd','0','--edit-key',config.fingerprint],input=b'disable\nquit\n',stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=30,check=True)
        listing=subprocess.run([*backup.gpg_arguments(config),'--with-colons','--list-keys',config.fingerprint],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=30,check=True).stdout.decode()
        self.assertTrue(any(line.startswith('pub:') and 'D' in line.split(':')[11] for line in listing.splitlines()))
        with self.assertRaisesRegex(backup.BackupError,'cannot encrypt before'):
            backup.backup(config,self.controller)
        self.assertEqual(self.controller.events,[])

    def test_revoked_real_gpg_recipient_refused_before_any_pause(self):
        config,_=self.recipient_fixture('revoked-recipient')
        secret=self.keyroot/'revoked-recipient-secret'
        certificate=(secret/'openpgp-revocs.d'/(config.fingerprint+'.rev')).read_bytes()
        marker=b':-----BEGIN PGP PUBLIC KEY BLOCK-----'
        certificate=certificate[certificate.index(marker)+1:]
        subprocess.run([*backup.gpg_arguments(config),'--import'],input=certificate,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=30,check=True)
        listing=subprocess.run([*backup.gpg_arguments(config),'--with-colons','--list-keys',config.fingerprint],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=30,check=True).stdout.decode()
        self.assertTrue(any(line.startswith('pub:r:') for line in listing.splitlines()))
        with self.assertRaisesRegex(backup.BackupError,'cannot encrypt before'):
            backup.backup(config,self.controller)
        self.assertEqual(self.controller.events,[])

    def test_primary_fingerprint_with_usable_linked_encryption_subkey_is_accepted(self):
        config,listing=self.recipient_fixture('withsubkey',usage='cert',subkey=True)
        self.assertTrue(any(line.startswith('sub:') for line in listing.splitlines()))
        backup.check_recipient(config)
        fingerprints=[line.split(':')[9] for line in listing.splitlines() if line.startswith('fpr:')]
        self.assertEqual(len(fingerprints),2)
        backup.check_recipient(dataclasses.replace(config,fingerprint=fingerprints[1]))
        self.assertEqual(self.controller.events,[])

    def test_public_only_keyring_required_for_backup(self):
        with self.assertRaisesRegex(backup.BackupError,'public-only'):
            backup.backup(self.restoring(),self.controller)
        self.assertEqual(self.controller.events,[])

    def test_dry_run_does_not_pause_or_encrypt(self):
        result=backup.dry_run(self.config,self.controller)
        self.assertTrue(result['dryRun']);self.assertGreater(result['files'],0)
        self.assertEqual(self.controller.events,[]);self.assertEqual(self.published(),[])
        self.assertFalse((self.root/'accounts/users.json.lock').exists())


if __name__ == '__main__': unittest.main()
