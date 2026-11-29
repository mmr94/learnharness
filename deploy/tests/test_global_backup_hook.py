"""Offline GLOBAL hook fixtures: no production service, crypto or policy change."""
import base64
import ctypes
import importlib.util
import io
import json
import multiprocessing
import os
from pathlib import Path
import signal
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest import mock

SPEC=importlib.util.spec_from_file_location('lh_global_hook',Path(__file__).parents[1]/'global-backup-hook.py')
hook=importlib.util.module_from_spec(SPEC);sys.modules[SPEC.name]=hook;SPEC.loader.exec_module(hook)


def fixture_identity(pid=None):
    pid=os.getpid() if pid is None else pid
    try:os.kill(pid,0)
    except ProcessLookupError:return None
    library=ctypes.CDLL('/usr/lib/libproc.dylib',use_errno=True)
    data=ctypes.create_string_buffer(136)
    if library.proc_pidinfo(pid,3,ctypes.c_uint64(0),data,len(data))!=len(data):raise RuntimeError('Fixture process identity unavailable.')
    seconds,micros=struct.unpack_from('QQ',data.raw,120)
    return {'pid':pid,'boot':'macos-test-only','start':f'{seconds}.{micros}'}


class FakeController:
    def __init__(self,root,units):
        self.root,self.units=root,units
        self.active=[hook.ops.GATEWAY_UNIT,'learnharness-runtime@disabled.service','learnharness-runtime@owner.service']
        self.events=[];self.fail_stop=None;self.fail_start=None
    def inventory(self):
        images=[{'unit':unit,'image':'learnharness-'+('gateway' if unit==hook.ops.GATEWAY_UNIT else 'personal')+':fixture', 'imageId':'sha256:'+'b'*64,'revision':'a'*40} for unit in self.active]
        return self.active[:],images
    def external_files(self):return [(self.units/name,'system/units/'+name) for name in hook.UNITS]
    def stop(self,unit):
        self.events.append(('stop',unit))
        if self.fail_stop==unit:raise hook.ops.BackupError('Fixture stop failed.')
    def start(self,unit):
        self.events.append(('start',unit))
        if self.fail_start==unit:raise hook.ops.BackupError('Fixture start failed.')
    def healthy(self,unit):self.events.append(('healthy',unit))
    def validate(self,units):
        if not set(units).issubset(self.active):raise hook.ops.BackupError('Unexpected recovery units.')


def crash_snapshot(settings,units,connection):
    controller=FakeController(settings.root,units)
    def stop(unit):connection.send(True);signal.pause()
    controller.stop=stop
    hook.snapshot(settings,controller)


def crash_recover(settings,units,connection):
    controller=FakeController(settings.root,units)
    def start(unit):connection.send(True);signal.pause()
    controller.start=start
    hook.recover(settings,controller,fixture=True)


class GlobalHookTests(unittest.TestCase):
    def setUp(self):
        if sys.platform=='darwin':
            adapter=mock.patch.object(hook.ops,'process_identity',fixture_identity);adapter.start();self.addCleanup(adapter.stop)
        self.temp=tempfile.TemporaryDirectory(prefix='lh-global-',dir='/tmp');self.base=Path(self.temp.name).resolve()
        self.root=self.base/'live';self.root.mkdir(mode=0o700)
        self.staging=self.base/'staging.fixture';self.staging.mkdir(mode=0o700)
        self.units=self.base/'systemd/system';self.units.mkdir(parents=True,mode=0o700)
        self.settings=hook.Settings.create(self.root,self.staging,fixture=True)
        for root in hook.COVERED_ROOTS-{'current-release.txt'}:(self.root/root).mkdir(mode=0o700)
        self.write('current-release.txt','fixture\n')
        encoded='scrypt$65536$8$1$'+base64.urlsafe_b64encode(bytes(16)).decode().rstrip('=')+'$'+base64.urlsafe_b64encode(bytes(64)).decode().rstrip('=')
        self.accounts={'version':1,'users':[{'id':'owner','username':'owner','passwordHash':encoded,'enabled':True,'sessionVersion':4,'upstreamPort':4109},{'id':'disabled','username':'disabled','passwordHash':encoded,'enabled':False,'sessionVersion':8,'upstreamPort':4200}]}
        self.write('accounts/users.json',json.dumps(self.accounts))
        for path,text in {
            'profile/data/chats/course.json':'{"messages":["synthetic learning evidence"]}',
            'profile/data/study/state.json':'{"sheets":["synthetic study sheet"]}',
            'profile/data/core-plugin-data/flashcards/state.json':'{"schedule":{"stability":3.5,"difficulty":4.2,"due":1900000000000},"reviews":[1,3,4]}',
            'profile/auth.json':'{"SYNTHETIC_API_KEY":"fixture-only"}',
            'profile/chatgpt-credentials.json':'{"synthetic":"app-owned credentials"}',
            'profile/.env.study-reminders.json':'{"synthetic":"push-device bindings"}',
            'profile/.env.study-webpush':'{"synthetic":"VAPID private material"}',
            'profile/materials/serial.log':'a legitimate serial observation',
            'profile/materials/measurements.tmp':'a legitimate user worksheet',
            'profile/materials/.env':'a legitimate user material',
            'profile/yarn.lock':'a legitimate user lockfile',
            'profile/materials/__pycache__/user.pyc':'legitimate user bytecode artifact',
            'private/upgrade-points/point/phase2-profile/__pycache__/user.pyc':'unique historical user bytecode',
            'deploy/__pycache__/helper.pyc':'conservatively preserved admin bytecode',
            'profiles/disabled/data/chats/disabled.json':'{"private":"disabled user"}',
            'profiles/orphan/data/chats/orphan.json':'{"private":"orphan profile not in account registry"}',
            'private/upgrade-points/point/phase2-profile/data/chats/unique.json':'{"unique":"only remaining phase2 evidence"}',
            'private/upgrade-points/point/phase2-profile/materials/unique.log':'unique rollback observation',
            'releases/old-source/unique-modified-source.ts':'a historical modification without an export proof',
            'bootstrap/unique-observation.log':'historical evidence in a build directory',
            'toolchain/unique-firmware.bin':'historical firmware artifact',
            'acme/unique-note.txt':'a misplaced user note that must still be preserved',
            'private/network-subnets.txt':'172.30.240.0/29\n',
            'private/network-guard-owner':'learnharness-network-guard-v1\n',
            'gateway-state/sessions.json':'{"version":1,"sessions":[{"fixture":"old"}]}',
            'gateway-state/handoffs.json':'{"version":1,"handoffs":[{"fixture":"old"}]}',
            'gateway-state/account-status/owner/.env.authority.json':'{"ephemeral":"must not restore"}',
            'deploy/users/owner.env':'LH_RELEASE=fixture\n',
            'deploy/user-hosts/owner.conf':'server_name owner.learning.mimtech.fr;\n',
            'deploy/network-guard.sh':'# synthetic guard fixture\n',
        }.items():self.write(path,text)
        self.report={'version':1,'commit':'a'*40,'archiveSha256':'c'*64,'archiveBytes':1234,'trackedIncluded':10,'trackedExcluded':0,'dryRun':False}
        self.write('private/source-exports/fixture.json',json.dumps(self.report))
        for unit in hook.UNITS:
            path=self.units/unit;path.write_text('[Unit]\nDescription=Synthetic\n');path.chmod(0o644)
        self.controller=FakeController(self.root,self.units)
    def tearDown(self):self.temp.cleanup()
    def write(self,name,text):
        path=self.root/name;path.parent.mkdir(parents=True,mode=0o700,exist_ok=True);path.write_text(text);path.chmod(0o600);return path
    def capture(self):return hook.snapshot(self.settings,self.controller)
    def restore(self,name='restored'):return hook.restore(self.staging/'learnharness',self.base/name,live_root=self.root)
    def inner_manifest(self):
        with tarfile.open(self.staging/'learnharness/state.tar') as archive:return json.load(archive.extractfile('manifest.json'))

    def test_complete_roundtrip_preserves_all_profiles_points_auth_fsrs_and_material_names(self):
        with mock.patch.object(hook.ops,'check_recipient',side_effect=AssertionError('No crypto API allowed.')):
            result=self.capture();report=self.restore()
        target=self.base/'restored'
        for name in ('profile/data/chats/course.json','profile/data/study/state.json','profile/data/core-plugin-data/flashcards/state.json','profile/auth.json','profile/chatgpt-credentials.json','profile/.env.study-reminders.json','profile/.env.study-webpush','profile/materials/serial.log','profile/materials/measurements.tmp','profile/materials/.env','profile/yarn.lock','profile/materials/__pycache__/user.pyc','private/upgrade-points/point/phase2-profile/__pycache__/user.pyc','deploy/__pycache__/helper.pyc','profiles/disabled/data/chats/disabled.json','profiles/orphan/data/chats/orphan.json','private/upgrade-points/point/phase2-profile/data/chats/unique.json','private/upgrade-points/point/phase2-profile/materials/unique.log','releases/old-source/unique-modified-source.ts','bootstrap/unique-observation.log','toolchain/unique-firmware.bin','acme/unique-note.txt'):
            self.assertEqual((target/name).read_bytes(),(self.root/name).read_bytes(),name)
            original=(self.root/name).stat();restored=(target/name).stat()
            self.assertEqual((restored.st_uid,restored.st_gid,stat.S_IMODE(restored.st_mode)),(original.st_uid,original.st_gid,stat.S_IMODE(original.st_mode)))
        restored_accounts=json.loads((target/'accounts/users.json').read_text())
        self.assertEqual([u['sessionVersion'] for u in restored_accounts['users']],[5,9])
        self.assertEqual([u['passwordHash'] for u in restored_accounts['users']],[u['passwordHash'] for u in self.accounts['users']])
        self.assertEqual(json.loads((target/'gateway-state/sessions.json').read_text()),{'version':1,'sessions':[]})
        self.assertEqual(json.loads((target/'gateway-state/handoffs.json').read_text()),{'version':1,'handoffs':[]})
        self.assertEqual(list((target/'gateway-state/account-status').iterdir()),[])
        self.assertFalse(report['productionActivated']);self.assertTrue(report['ownershipPreserved']);self.assertEqual(report['accountAuthoritiesRotated'],2)
        self.assertEqual((self.staging/'learnharness/state.tar').stat().st_mode&0o777,0o600)
        self.assertEqual(result['servicesResumed'],3)
        self.assertEqual([unit for event,unit in self.controller.events if event=='stop'],self.controller.active)
        self.assertEqual({unit for event,unit in self.controller.events if event=='start'},set(self.controller.active))
        self.assertEqual([unit for event,unit in self.controller.events if event=='start'][-1],hook.ops.GATEWAY_UNIT)
        self.assertFalse(hook.journal_path(self.settings).exists());self.assertFalse((self.root/'accounts/users.json.lock').exists())
        coverage=self.inner_manifest()['coverage']
        self.assertEqual(coverage['private']['role'],'covered');self.assertEqual(coverage['releases']['role'],'covered')

    def test_global_dry_run_creates_no_files_or_service_events(self):
        before=set(self.base.rglob('*'))
        result=hook.snapshot(self.settings,self.controller,dry_run=True)
        self.assertEqual(result,{'dryRun':True,'servicesPaused':0,'filesCreated':0})
        self.assertEqual(before,set(self.base.rglob('*')));self.assertEqual(self.controller.events,[])
        env={**os.environ,'BACKUP_DRY_RUN':'yes'}
        cli=subprocess.run([sys.executable,'-I','-B',str(Path(hook.__file__)),'snapshot'],env=env,capture_output=True,text=True)
        self.assertEqual(cli.returncode,0,cli.stderr)
        self.assertEqual(before,set(self.base.rglob('*')))

    def test_missing_verified_provenance_refuses_before_any_pause(self):
        (self.root/'private/source-exports/fixture.json').unlink()
        with self.assertRaises(hook.ops.BackupError):self.capture()
        self.assertEqual(self.controller.events,[]);self.assertEqual(list(self.staging.iterdir()),[])

    def test_mismatched_image_revision_refuses_before_pause(self):
        original=self.controller.inventory
        def changed():
            units,images=original();images[-1]['revision']='d'*40;return units,images
        self.controller.inventory=changed
        with self.assertRaises(hook.ops.BackupError):self.capture()
        self.assertEqual(self.controller.events,[])

    def test_unknown_root_path_refuses_before_pause_instead_of_omission(self):
        self.write('unclassified-unique-firmware.bin','unique user material')
        with self.assertRaisesRegex(hook.ops.BackupError,'unclassified'):self.capture()
        self.assertEqual(self.controller.events,[]);self.assertEqual(list(self.staging.iterdir()),[])

    def test_capacity_is_measured_not_assumed_two_gib_and_refuses_before_pause(self):
        _,entries,_,_=hook.source_inventory(self.settings,self.controller,self.root/'private/source-exports/fixture.json')
        entries['profile/large']={'type':'file','size':3*1024**3,'mode':0o600,'uid':os.getuid(),'gid':os.getgid(),'mtimeNs':0}
        with mock.patch.object(hook.shutil,'disk_usage',return_value=shutil_usage(10*1024**3)):
            self.assertGreater(hook.check_capacity(self.settings,entries),3*1024**3)
        with mock.patch.object(hook.shutil,'disk_usage',return_value=shutil_usage(1)):
            with self.assertRaises(hook.ops.BackupError):self.capture()
        self.assertEqual(self.controller.events,[])

    def test_stop_failure_and_write_failure_resume_only_prior_active(self):
        self.controller.fail_stop='learnharness-runtime@disabled.service'
        with self.assertRaises(hook.ops.BackupError):self.capture()
        self.assertEqual({unit for event,unit in self.controller.events if event=='start'},set(self.controller.active))
        self.assertFalse((self.staging/'learnharness').exists());self.assertFalse(hook.journal_path(self.settings).exists())
        self.controller.fail_stop=None;self.controller.events=[]
        with mock.patch.object(hook,'write_tar',side_effect=OSError('Synthetic write failure.')):
            with self.assertRaises(OSError):self.capture()
        self.assertEqual({unit for event,unit in self.controller.events if event=='start'},set(self.controller.active))
        self.assertEqual(list(self.staging.iterdir()),[])

    def test_sigterm_resumes_and_does_not_publish(self):
        def stop(unit):self.controller.events.append(('stop',unit));os.kill(os.getpid(),signal.SIGTERM)
        self.controller.stop=stop
        with self.assertRaises(hook.ops.BackupInterrupted):self.capture()
        self.assertEqual({unit for event,unit in self.controller.events if event=='start'},set(self.controller.active))
        self.assertFalse((self.staging/'learnharness').exists());self.assertFalse(hook.journal_path(self.settings).exists())

    def test_sigkill_then_sigkill_recover_adopts_same_lock_and_retries(self):
        context=multiprocessing.get_context('fork')
        parent,child=context.Pipe();process=context.Process(target=crash_snapshot,args=(self.settings,self.units,child));process.start()
        self.assertTrue(parent.poll(10));parent.recv();os.kill(process.pid,signal.SIGKILL);process.join(10)
        inode=(self.root/'accounts/users.json.lock').stat().st_ino
        parent,child=context.Pipe();process=context.Process(target=crash_recover,args=(self.settings,self.units,child));process.start()
        self.assertTrue(parent.poll(10));parent.recv();os.kill(process.pid,signal.SIGKILL);process.join(10)
        self.assertEqual((self.root/'accounts/users.json.lock').stat().st_ino,inode)
        result=hook.recover(self.settings,self.controller,fixture=True)
        self.assertEqual(result['recovered'],3)
        self.assertEqual({unit for event,unit in self.controller.events if event=='start'},set(self.controller.active))
        self.assertFalse(hook.journal_path(self.settings).exists());self.assertFalse((self.root/'accounts/users.json.lock').exists())
        self.assertEqual(list(self.staging.iterdir()),[])

    def killed_snapshot(self):
        context=multiprocessing.get_context('fork');parent,child=context.Pipe()
        process=context.Process(target=crash_snapshot,args=(self.settings,self.units,child));process.start()
        self.assertTrue(parent.poll(10));parent.recv();os.kill(process.pid,signal.SIGKILL);process.join(10)
        return hook.ops.read_json(hook.journal_path(self.settings))

    def test_recovery_resumes_even_after_global_job_removed_staging(self):
        import shutil
        self.killed_snapshot();shutil.rmtree(self.staging)
        self.assertEqual(hook.recover(self.settings,self.controller,fixture=True)['recovered'],3)
        self.assertEqual({unit for event,unit in self.controller.events if event=='start'},set(self.controller.active))
        self.assertFalse(hook.journal_path(self.settings).exists())

    def test_recovery_never_follows_replaced_partial_and_still_resumes(self):
        import shutil
        value=self.killed_snapshot();partial=Path(value['partial']['path']);shutil.rmtree(partial)
        other=self.base/'operator-data';other.mkdir();sentinel=other/'sentinel';sentinel.write_text('preserve')
        partial.symlink_to(other,target_is_directory=True)
        result=hook.recover(self.settings,self.controller,fixture=True)
        self.assertEqual(result['recovered'],3);self.assertFalse(result['partialDiscarded'])
        self.assertTrue(partial.is_symlink());self.assertEqual(sentinel.read_text(),'preserve')

    def test_unknown_material_in_lease_namespace_refuses_instead_of_omission(self):
        self.write('gateway-state/account-status/owner/unique-note.txt','unique user material in wrong namespace')
        with self.assertRaisesRegex(hook.ops.BackupError,'unknown lease'):self.capture()
        self.assertEqual(self.controller.events,[])

    def test_resume_failure_retains_journal_and_lock_and_never_publishes(self):
        self.controller.fail_start=hook.ops.GATEWAY_UNIT
        with self.assertRaises(hook.ops.BackupError):self.capture()
        self.assertTrue(hook.journal_path(self.settings).is_file());self.assertTrue((self.root/'accounts/users.json.lock').is_file())
        self.assertFalse((self.staging/'learnharness').exists())
        with self.assertRaisesRegex(hook.ops.BackupError,'still running'):hook.recover(self.settings,self.controller,fixture=True)

    def test_corruption_or_truncation_does_not_publish_restore(self):
        self.capture();archive=self.staging/'learnharness/state.tar';original=archive.read_bytes()
        for data in (original[:-3],original[:100]+b'X'+original[101:]):
            archive.write_bytes(data)
            with self.assertRaises(hook.ops.BackupError):self.restore()
            self.assertFalse((self.base/'restored').exists())

    def test_restore_never_overwrites_or_implicitly_remaps_uid(self):
        self.capture();existing=self.base/'existing';existing.mkdir();sentinel=existing/'sentinel';sentinel.write_text('preserve')
        for target in (existing,self.root/'new',self.staging/'learnharness/new'):
            with self.assertRaises(hook.ops.BackupError):hook.restore(self.staging/'learnharness',target,live_root=self.root)
        original=hook.apply_metadata
        def denied(path,entry,**kwargs):
            if path.name=='auth.json':raise PermissionError('Synthetic ownership denial.')
            return original(path,entry,**kwargs)
        with mock.patch.object(hook,'apply_metadata',side_effect=denied):
            with self.assertRaises(PermissionError):self.restore()
        self.assertFalse((self.base/'restored').exists());self.assertEqual(sentinel.read_text(),'preserve')

    def test_symlink_and_hardlink_sources_are_refused_before_pause(self):
        outside=self.base/'outside';outside.write_text('not in scope');link=self.root/'profile/link';link.symlink_to(outside)
        with self.assertRaises(hook.ops.BackupError):self.capture()
        link.unlink();os.link(outside,link)
        with self.assertRaises(hook.ops.BackupError):self.capture()
        self.assertEqual(self.controller.events,[])

    def rewrite_snapshot(self, rename=None, kind=None):
        directory=self.staging/'learnharness';path=directory/'state.tar'
        with tarfile.open(path) as source:
            manifest=json.load(source.extractfile('manifest.json'))
            values=[]
            for member in source:
                if member.name=='manifest.json':continue
                values.append((member,source.extractfile(member).read() if member.isfile() else None))
        selected='profile/materials/serial.log'
        if rename:
            manifest['entries'][rename]=manifest['entries'].pop(selected)
        encoded=json.dumps(manifest,separators=(',',':'),ensure_ascii=False).encode()
        with tarfile.open(path,mode='w',format=tarfile.GNU_FORMAT) as output:
            header=tarfile.TarInfo('manifest.json');header.mode=0o600;header.size=len(encoded);output.addfile(header,io.BytesIO(encoded))
            for member,data in values:
                if member.name==selected:
                    if rename:member.name=rename
                    if kind:
                        member.type=kind;member.linkname='../../outside';member.size=0;data=None
                output.addfile(member,io.BytesIO(data) if data is not None else None)
        summary=hook.ops.read_json(directory/'manifest.json')
        summary.update(archiveBytes=path.stat().st_size,archiveSha256=hook.ops.digest_file(path),manifestSha256=hook.hashlib.sha256(encoded).hexdigest())
        hook.ops.atomic_json(directory/'manifest.json',summary)

    def test_self_consistent_hostile_tar_cannot_traverse_or_restore_links(self):
        self.capture();self.rewrite_snapshot(rename='../escaped')
        with self.assertRaises(hook.ops.BackupError):self.restore()
        self.assertFalse((self.base/'restored').exists());self.assertFalse((self.base/'escaped').exists())
        # A fresh job fixture with valid checksums but a forbidden symlink header.
        import shutil
        shutil.rmtree(self.staging/'learnharness');self.capture();self.rewrite_snapshot(kind=tarfile.SYMTYPE)
        with self.assertRaises(hook.ops.BackupError):self.restore()
        self.assertFalse((self.base/'restored').exists())

    def test_added_unique_file_after_directory_listing_refuses_publication(self):
        original=hook.metadata;added=False
        def changing(path,**kwargs):
            nonlocal added
            result=original(path,**kwargs)
            if kwargs.get('digest') and path.name=='serial.log' and not added:
                added=True;self.write('profile/materials/new-unique.txt','must not be silently omitted')
            return result
        with mock.patch.object(hook,'metadata',side_effect=changing):
            with self.assertRaisesRegex(hook.ops.BackupError,'directory changed'):self.capture()
        self.assertTrue(added);self.assertFalse((self.staging/'learnharness').exists())
        self.assertFalse(hook.journal_path(self.settings).exists())
        self.assertEqual({unit for event,unit in self.controller.events if event=='start'},set(self.controller.active))

    def test_directory_mutation_during_tar_write_refuses_publication(self):
        original=hook.write_tar
        def changing(*args,**kwargs):
            result=original(*args,**kwargs)
            (self.root/'profile/materials/serial.log').rename(self.root/'profile/materials/moved.log')
            return result
        with mock.patch.object(hook,'write_tar',side_effect=changing):
            with self.assertRaisesRegex(hook.ops.BackupError,'directory changed'):self.capture()
        self.assertFalse((self.staging/'learnharness').exists());self.assertFalse(hook.journal_path(self.settings).exists())

    def wrapper_fixture(self):
        original=self.base/'original.sh'
        original.write_text('#!/bin/sh\nprintf \'original\\n\' >> "$EVENTS"\nif [ "${ORIGINAL_FAIL-no}" = yes ]; then exit 7; fi\n');original.chmod(0o700)
        helper=self.base/'helper.py'
        helper.write_text('import os\nif os.environ["BACKUP_DRY_RUN"] != "yes":\n with open(os.environ["EVENTS"],"a") as f:f.write("learnharness\\n")\n')
        adapter=self.base/'stat-fixture'
        adapter.write_text('#!/usr/bin/env python3\nimport os,sys,stat\ns=os.stat(sys.argv[-1])\nprint(format(stat.S_IMODE(s.st_mode),"o") if sys.argv[2]=="%a" else s.st_uid)\n');adapter.chmod(0o700)
        source=(Path(hook.__file__).parent/'global-backup-before.example').read_text()
        self.assertIn('== 0 ]]',source)  # Production wrapper requires root ownership.
        # Only this private fixture clone adapts fixed system paths and test UID.
        source=source.replace('/root/server-backup/before_backup.sh',str(original)).replace('/var/www/learnharness/deploy/global-backup-hook.py',str(helper)).replace('/usr/bin/stat',str(adapter)).replace('^/var/backups/server-backup/staging', '^'+str(self.base/'staging')).replace('== 0 ]]','== '+str(os.geteuid())+' ]]')
        wrapper=self.base/'wrapper.sh';wrapper.write_text(source);wrapper.chmod(0o700)
        events=self.base/'events'
        env={**os.environ,'BACKUP_DRY_RUN':'no','BACKUP_MODE_NAME':'history','BACKUP_STAGING_DIR':str(self.staging),'EVENTS':str(events)}
        return wrapper,env,events

    def test_wrapper_calls_original_once_before_learnharness(self):
        wrapper,env,events=self.wrapper_fixture()
        result=subprocess.run(['bash',str(wrapper)],env=env,capture_output=True,text=True)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual(events.read_text().splitlines(),['original','learnharness'])

    def test_wrapper_original_failure_blocks_learnharness(self):
        wrapper,env,events=self.wrapper_fixture();env['ORIGINAL_FAIL']='yes'
        result=subprocess.run(['bash',str(wrapper)],env=env,capture_output=True,text=True)
        self.assertEqual(result.returncode,7,result.stderr)
        self.assertEqual(events.read_text().splitlines(),['original'])

    def test_wrapper_dry_run_calls_neither_database_dump_nor_snapshot(self):
        wrapper,env,events=self.wrapper_fixture();env['BACKUP_DRY_RUN']='yes'
        before=set(self.staging.iterdir())
        result=subprocess.run(['bash',str(wrapper)],env=env,capture_output=True,text=True)
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertFalse(events.exists());self.assertEqual(set(self.staging.iterdir()),before)

    def test_rotating_all_restored_accounts_refuses_overflow(self):
        self.accounts['users'][0]['sessionVersion']=9007199254740991
        self.write('accounts/users.json',json.dumps(self.accounts));self.capture()
        with self.assertRaises(hook.ops.BackupError):self.restore()
        self.assertFalse((self.base/'restored').exists())


def shutil_usage(free):
    import collections
    return collections.namedtuple('usage','total used free')(free*2,free,free)


if __name__=='__main__':unittest.main()
