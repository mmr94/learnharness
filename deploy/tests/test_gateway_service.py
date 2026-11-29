import copy, json, os, pathlib, subprocess, tempfile, unittest
REPO = pathlib.Path(__file__).resolve().parents[2]
BASE = {'Name': '/learnharness-account-gateway', 'Config': {'Labels': {'learnharness.gateway': 'accounts', 'learnharness.release': 'valid-1', 'com.docker.compose.project': 'learnharness-accounts', 'com.docker.compose.service': 'gateway'}, 'Image': 'learnharness-gateway:valid-1', 'User': 'node', 'Cmd': ['node', 'gateway/server.mjs'], 'Entrypoint': ['docker-entrypoint.sh'], 'Env': ['PATH=/usr/bin', 'NODE_ENV=production', 'LH_GATEWAY_PORT=4110', 'LH_PUBLIC_ORIGIN=https://learning.mimtech.fr', 'LH_USERS_FILE=/accounts/users.json', 'LH_SESSIONS_FILE=/state/sessions.json']}, 'HostConfig': {'RestartPolicy': {'Name': 'no'}, 'NetworkMode': 'host', 'Privileged': False, 'ReadonlyRootfs': True, 'CapDrop': ['ALL'], 'CapAdd': None, 'SecurityOpt': ['no-new-privileges:true'], 'Devices': [], 'PidMode': '', 'PortBindings': {}, 'Tmpfs': {'/tmp': 'rw,noexec,nosuid'}}, 'Mounts': [{'Destination': '/accounts', 'Source': '/var/www/learnharness/accounts', 'RW': False, 'Type': 'bind'}, {'Destination': '/state', 'Source': '/var/www/learnharness/gateway-state', 'RW': True, 'Type': 'bind'}]}
MOCK = "#!/usr/bin/env python3\nimport json,os,pathlib,sys\nname=pathlib.Path(sys.argv[0]).name;args=sys.argv[1:];root=pathlib.Path(os.environ['LH_TEST_ROOT']);p=root/'fixture.json'\nwith (root/'events.jsonl').open('a') as log: log.write(json.dumps([name,*args])+'\\n')\nobj=json.loads(p.read_text())\nif name=='docker':\n if args[:2]==['image','inspect']:sys.exit(0)\n if args[0]=='inspect':\n  if os.environ.get('FAIL_INSPECT'):print(json.dumps(obj));sys.exit(1)\n  fmt=args[args.index('--format')+1]\n  if fmt=='{{.Config.Image}}':print(obj['Config']['Image'])\n  elif 'State.Health' in fmt:print('unhealthy' if os.environ.get('FAIL_HEALTH') else 'healthy')\n  else:print(json.dumps(obj))\n elif args[0]=='compose':\n  if os.environ.get('FAIL_CREATE'):sys.exit(1)\n  obj['Config']['Labels'].update({'learnharness.gateway':'accounts','learnharness.release':os.environ['LH_RELEASE']});obj['HostConfig']['RestartPolicy']['Name']='no';p.write_text(json.dumps(obj))\n elif args[0]=='stop':pass\n else:sys.exit(1)\nelif name=='systemctl':\n if args[0]=='show':print('loaded')\n elif args[0]=='enable' and os.environ.get('FAIL_START'):sys.exit(1)\n"

class GatewayTests(unittest.TestCase):

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='lh-gateway-service-')
        self.root = pathlib.Path(self.tmp.name)
        b = self.root / 'bin'
        b.mkdir()
        (self.root / 'deploy').mkdir()
        (self.root / 'current-release.txt').write_text('valid-1\n')
        for name in ['docker', 'systemctl', 'flock', 'sleep']:
            f = b / name
            f.write_text(MOCK)
            f.chmod(448)
        f = b / 'sudo'
        f.write_text('#!/bin/sh\nshift\nexec "$@"\n')
        f.chmod(448)
        for name in ['gateway-prepare.sh', 'migrate-gateway-service.sh']:
            s = (REPO / 'deploy' / name).read_text().replace('cd /var/www/learnharness', 'cd "$LH_TEST_ROOT"')
            (self.root / 'deploy' / name).write_text(s)
        self.env = {**os.environ, 'PATH': str(b) + ':' + os.environ['PATH'], 'LH_TEST_ROOT': str(self.root)}

    def tearDown(self):
        self.tmp.cleanup()

    def run_script(self, name, obj=None, **extra):
        (self.root / 'fixture.json').write_text(json.dumps(BASE if obj is None else obj))
        (self.root / 'events.jsonl').write_text('')
        r = subprocess.run(['sh', str(self.root / 'deploy' / name)], env={**self.env, **extra}, capture_output=True, text=True, timeout=15)
        events = [json.loads(x) for x in (self.root / 'events.jsonl').read_text().splitlines()]
        return (r, events)

    def test_valid_and_rejections(self):
        self.assertEqual(self.run_script('gateway-prepare.sh')[0].returncode, 0)
        mutations = [lambda x: x['Config']['Labels'].update({'learnharness.gateway': 'other'}), lambda x: x.update(Name='/another-service'), lambda x: x['HostConfig']['RestartPolicy'].update(Name='unless-stopped'), lambda x: x['HostConfig'].update(NetworkMode='bridge'), lambda x: x['Mounts'][0].update(RW=True), lambda x: x['Mounts'].append({'Destination': '/var/run/docker.sock', 'Source': '/var/run/docker.sock', 'RW': True, 'Type': 'bind'}), lambda x: x['Config']['Env'].append('API_KEY=SYNTHETIC_SECRET_MUST_NOT_LEAK'), lambda x: x['Config'].update(Image='untrusted:valid-1'), lambda x: x['Config'].update(Cmd=['node', 'other.js']), lambda x: x['HostConfig'].update(Privileged=True), lambda x: x['HostConfig'].update(ReadonlyRootfs=False), lambda x: x['HostConfig'].update(CapAdd=['SYS_ADMIN'])]
        for mutate in mutations:
            obj = copy.deepcopy(BASE)
            mutate(obj)
            r, _ = self.run_script('gateway-prepare.sh', obj)
            self.assertNotEqual(r.returncode, 0)
            self.assertNotIn('SYNTHETIC_SECRET_MUST_NOT_LEAK', r.stdout + r.stderr)

    def test_optional_status_directory_exact(self):
        obj = copy.deepcopy(BASE)
        obj['Config']['Env'].append('LH_ACCOUNT_STATUS_DIR=/state/account-status')
        self.assertEqual(self.run_script('gateway-prepare.sh', obj)[0].returncode, 0)
        obj['Config']['Env'][-1] = 'LH_ACCOUNT_STATUS_DIR=/profile'
        self.assertNotEqual(self.run_script('gateway-prepare.sh', obj)[0].returncode, 0)

    def test_python_optimization_environment_cannot_disable_admission(self):
        obj = copy.deepcopy(BASE)
        obj['HostConfig']['Privileged'] = True
        self.assertNotEqual(self.run_script('gateway-prepare.sh', obj, PYTHONOPTIMIZE='1')[0].returncode, 0)

    def test_inspect_failure_with_valid_output_is_refused(self):
        self.assertNotEqual(self.run_script('gateway-prepare.sh', FAIL_INSPECT='1')[0].returncode, 0)

    def legacy(self):
        obj = copy.deepcopy(BASE)
        del obj['Config']['Labels']['learnharness.gateway']
        del obj['Config']['Labels']['learnharness.release']
        obj['HostConfig']['RestartPolicy']['Name'] = 'unless-stopped'
        return obj

    def test_legacy_migration_only_gateway_unchanged_image(self):
        r, events = self.run_script('migrate-gateway-service.sh', self.legacy())
        self.assertEqual(r.returncode, 0, r.stderr)
        created = json.loads((self.root / 'fixture.json').read_text())
        self.assertEqual(created['Config']['Image'], BASE['Config']['Image'])
        self.assertEqual(created['HostConfig']['RestartPolicy']['Name'], 'no')
        self.assertNotIn('learnharness-runtime', json.dumps(events))
        self.assertIn(['systemctl', 'enable', '--now', 'learnharness-gateway.service'], events)

    def test_unowned_legacy_rejected_before_stop(self):
        obj = self.legacy()
        obj['Config']['Labels']['com.docker.compose.project'] = 'other'
        r, events = self.run_script('migrate-gateway-service.sh', obj)
        self.assertNotEqual(r.returncode, 0)
        self.assertFalse(any(('stop' in e or 'compose' in e for e in events)))

    def test_current_release_mismatch_rejected_before_stop(self):
        obj = self.legacy()
        obj['Config']['Image'] = 'learnharness-gateway:other'
        r, events = self.run_script('migrate-gateway-service.sh', obj)
        self.assertNotEqual(r.returncode, 0)
        self.assertFalse(any(('stop' in e or 'compose' in e for e in events)))

    def test_create_or_start_failures_stop_only_gateway(self):
        for failure in ['FAIL_CREATE', 'FAIL_START']:
            r, events = self.run_script('migrate-gateway-service.sh', self.legacy(), **{failure: '1'})
            self.assertNotEqual(r.returncode, 0)
            self.assertIn(['docker', 'stop', '-t', '20', 'learnharness-account-gateway'], events)
            self.assertNotIn('learnharness-runtime', json.dumps(events))
            self.assertNotIn('disable', json.dumps(events))
if __name__ == '__main__':
    unittest.main(verbosity=2)
