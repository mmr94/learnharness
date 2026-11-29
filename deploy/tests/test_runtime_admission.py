"""Account runtime admission fixtures. No Docker or systemd mutation is used."""
from copy import deepcopy
import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


MODULE = Path(__file__).parents[1] / "runtime-admission.py"
SPEC = importlib.util.spec_from_file_location("runtime_admission", MODULE)
admission = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(admission)


class RuntimeAdmissionTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.uid = os.getuid()
        self.identity = "owner"
        admission.prepare_directories(self.root, self.identity, uid=self.uid)
        profile, authority = admission.paths(self.root, self.identity)
        self.descriptor = {
            "LH_USER_ID": "owner", "LH_UPSTREAM_PORT": "4109",
            "LH_USER_PROFILE": str(profile), "LH_USER_NETWORK": "learnharness-owner",
            "LH_USER_IP": "172.30.240.2", "LH_USER_SUBNET": "172.30.240.0/29",
            "LH_RELEASE": "fixture-release",
        }
        self.item = {
            "Name": "/learnharness-user-owner",
            "Config": {
                "Labels": {"learnharness.user": "owner"}, "Image": "learnharness-personal:fixture-release",
                "User": "node", "Entrypoint": ["sh", "/app/deploy/entrypoint.sh"],
                "Env": ["HOSTNAME=0.0.0.0", "PORT=3000", "NEXT_TELEMETRY_DISABLED=1",
                        "LH_ALLOWED_HOSTS=owner.learning.mimtech.fr", "LH_DATA_DIR=/profile/data",
                        "LH_AUTH_FILE=/profile/auth.json", "LH_ACCOUNT_ID=owner",
                        "LH_ACCOUNT_AUTHORITY_FILE=/account-status/.env.authority.json"],
            },
            "HostConfig": {
                "RestartPolicy": {"Name": "no"}, "NetworkMode": "learnharness-owner",
                "Privileged": False, "ReadonlyRootfs": True, "CapAdd": None, "CapDrop": ["ALL"],
                "SecurityOpt": ["no-new-privileges:true"], "Devices": [], "PidMode": "",
                "Sysctls": {"net.ipv6.conf.all.disable_ipv6": "1", "net.ipv6.conf.default.disable_ipv6": "1"},
                "PortBindings": {"3000/tcp": [{"HostIp": "127.0.0.1", "HostPort": "4109"}]},
            },
            "NetworkSettings": {"Networks": {"learnharness-owner": {"IPAMConfig": {"IPv4Address": "172.30.240.2"}}}},
            "Mounts": [
                {"Type": "bind", "Source": str(profile), "Destination": "/profile", "RW": True},
                {"Type": "bind", "Source": str(authority), "Destination": "/account-status", "RW": False},
            ],
        }

    def validate(self, item=None, descriptor=None):
        return admission.validate_container(item or self.item, descriptor or self.descriptor,
                                            self.root, self.identity, uid=self.uid)

    def test_private_leaf_mount_without_issued_lease_is_admitted(self):
        self.assertEqual(self.validate(), "172.30.240.0/29")
        _, authority = admission.paths(self.root, self.identity)
        self.assertFalse((authority / ".env.authority.json").exists())
        self.assertEqual(authority.stat().st_mode & 0o777, 0o700)

    def test_prepare_preserves_profile_data_and_existing_gateway_lease(self):
        profile, authority = admission.paths(self.root, self.identity)
        record = profile / "data" / "fixture.json"
        record.write_text("synthetic course")
        lease = authority / ".env.authority.json"
        lease.write_text("synthetic gateway lease")
        lease.chmod(0o600)
        admission.prepare_directories(self.root, self.identity, uid=self.uid)
        self.assertEqual(record.read_text(), "synthetic course")
        self.assertEqual(lease.read_text(), "synthetic gateway lease")
        self.assertEqual(self.validate(), "172.30.240.0/29")

    def test_other_account_uses_only_its_own_leaf(self):
        identity = "student-1"
        admission.prepare_directories(self.root, identity, uid=self.uid)
        profile, authority = admission.paths(self.root, identity)
        self.assertEqual(profile, self.root / "profiles" / identity)
        self.assertEqual(authority, self.root / "gateway-state" / "account-status" / identity)
        self.assertFalse((authority / ".env.authority.json").exists())

    def test_second_account_is_admitted_on_its_own_profile_port_and_subnet(self):
        identity = "student-1"
        admission.prepare_directories(self.root, identity, uid=self.uid)
        profile, authority = admission.paths(self.root, identity)
        descriptor = {**self.descriptor, "LH_USER_ID": identity, "LH_UPSTREAM_PORT": "4200",
                      "LH_USER_PROFILE": str(profile), "LH_USER_NETWORK": "learnharness-student-1",
                      "LH_USER_SUBNET": "172.30.240.8/29", "LH_USER_IP": "172.30.240.10"}
        item = deepcopy(self.item)
        item["Name"] = "/learnharness-user-" + identity
        item["Config"]["Labels"]["learnharness.user"] = identity
        item["Config"]["Env"] = [entry.replace("owner", identity) for entry in item["Config"]["Env"]]
        item["HostConfig"]["NetworkMode"] = "learnharness-student-1"
        item["HostConfig"]["PortBindings"]["3000/tcp"][0]["HostPort"] = "4200"
        item["NetworkSettings"]["Networks"] = {"learnharness-student-1": {"IPAMConfig": {"IPv4Address": "172.30.240.10"}}}
        item["Mounts"][0]["Source"] = str(profile)
        item["Mounts"][1]["Source"] = str(authority)
        self.assertEqual(admission.validate_container(item, descriptor, self.root, identity, uid=self.uid), "172.30.240.8/29")

    def test_canonical_identity_rejects_traversal_and_boundary_errors(self):
        for identity in ("", ".", "..", "../owner", "Owner", "-owner", "owner-", "x" * 64, "a/b", "a\nb"):
            with self.subTest(identity=identity):
                with self.assertRaises(admission.AdmissionError):
                    admission.prepare_directories(self.root, identity, uid=self.uid)
        self.assertEqual(admission.valid_id("a"), "a")
        self.assertEqual(admission.valid_id("x" * 63), "x" * 63)

    def test_shared_parent_other_leaf_writable_or_extra_mount_is_rejected(self):
        changes = (
            lambda item: item["Mounts"][1].update(Source=str(self.root / "gateway-state")),
            lambda item: item["Mounts"][1].update(Source=str(self.root / "gateway-state/account-status/other")),
            lambda item: item["Mounts"][1].update(RW=True),
            lambda item: item["Mounts"].append({"Type": "bind", "Source": "/var/run/docker.sock", "Destination": "/socket", "RW": True}),
            lambda item: item["Mounts"][0].update(Source=str(self.root / "profiles/other")),
            lambda item: item["Mounts"][0].update(RW=False),
            lambda item: item["Mounts"].pop(),
        )
        for change in changes:
            item = deepcopy(self.item)
            change(item)
            with self.assertRaises(admission.AdmissionError):
                self.validate(item)

    def test_legacy_container_without_authority_environment_is_rejected(self):
        item = deepcopy(self.item)
        item["Config"]["Env"] = [entry for entry in item["Config"]["Env"] if not entry.startswith("LH_ACCOUNT_")]
        with self.assertRaises(admission.AdmissionError):
            self.validate(item)

    def test_wrong_identity_host_authority_or_duplicate_env_is_rejected(self):
        for replacement in ("LH_ACCOUNT_ID=other", "LH_ALLOWED_HOSTS=learning.mimtech.fr", "LH_ACCOUNT_AUTHORITY_FILE=/state/account-status/owner/.env.authority.json"):
            item = deepcopy(self.item)
            key = replacement.partition("=")[0]
            item["Config"]["Env"] = [replacement if entry.startswith(key + "=") else entry for entry in item["Config"]["Env"]]
            with self.assertRaises(admission.AdmissionError):
                self.validate(item)
        item = deepcopy(self.item)
        item["Config"]["Env"].append("LH_ACCOUNT_ID=owner")
        with self.assertRaises(admission.AdmissionError):
            self.validate(item)

    def test_start_guard_preconditions_reject_relaxed_runtime(self):
        changes = (
            lambda item: item.update(Name="/unowned"),
            lambda item: item["Config"]["Labels"].update({"learnharness.user": "other"}),
            lambda item: item["Config"].update(Image="learnharness-personal:other"),
            lambda item: item["Config"].update(User="root"),
            lambda item: item["HostConfig"]["RestartPolicy"].update(Name="always"),
            lambda item: item["HostConfig"].update(NetworkMode="host"),
            lambda item: item["HostConfig"].update(Privileged=True),
            lambda item: item["HostConfig"]["Sysctls"].update({"net.ipv6.conf.all.disable_ipv6": "0"}),
            lambda item: item["HostConfig"]["PortBindings"]["3000/tcp"][0].update(HostIp="0.0.0.0"),
            lambda item: item["NetworkSettings"]["Networks"]["learnharness-owner"]["IPAMConfig"].update(IPv4Address="172.30.240.3"),
        )
        for change in changes:
            item = deepcopy(self.item)
            change(item)
            with self.assertRaises(admission.AdmissionError):
                self.validate(item)

    def test_descriptor_cannot_redirect_profile_guard_or_port(self):
        for key, value in (("LH_USER_ID", "other"), ("LH_UPSTREAM_PORT", "4200"),
                           ("LH_USER_PROFILE", str(self.root / "profiles/other")),
                           ("LH_USER_NETWORK", "shared"), ("LH_USER_IP", "172.30.240.3"),
                           ("LH_USER_SUBNET", "10.0.0.0/8")):
            descriptor = {**self.descriptor, key: value}
            with self.assertRaises(admission.AdmissionError):
                self.validate(descriptor=descriptor)

    def test_symlink_authority_directory_or_profile_is_rejected(self):
        profile, authority = admission.paths(self.root, self.identity)
        for target in (authority, profile / "materials"):
            target.rmdir()
            target.symlink_to(self.root, target_is_directory=True)
            with self.assertRaises(admission.AdmissionError):
                admission.prepare_directories(self.root, self.identity, uid=self.uid)
            target.unlink()
            target.mkdir(mode=0o700)

    def test_symlink_or_public_authority_file_is_rejected(self):
        _, authority = admission.paths(self.root, self.identity)
        lease = authority / ".env.authority.json"
        lease.symlink_to(authority / "absent")
        with self.assertRaises(admission.AdmissionError):
            self.validate()
        lease.unlink()
        lease.write_text("fixture")
        lease.chmod(0o644)
        with self.assertRaises(admission.AdmissionError):
            self.validate()

    def test_descriptor_file_rejects_symlinks_duplicates_and_public_mode(self):
        directory = self.root / "deploy/users"
        directory.mkdir(parents=True)
        file = directory / "owner.env"
        text = "\n".join(key + "=" + value for key, value in self.descriptor.items()) + "\n"
        file.write_text(text)
        file.chmod(0o600)
        self.assertEqual(admission.read_descriptor(self.root, "owner", uid=self.uid), self.descriptor)
        file.chmod(0o644)
        with self.assertRaises(admission.AdmissionError):
            admission.read_descriptor(self.root, "owner", uid=self.uid)
        file.chmod(0o600)
        file.write_text(text + "LH_USER_ID=owner\n")
        with self.assertRaises(admission.AdmissionError):
            admission.read_descriptor(self.root, "owner", uid=self.uid)
        file.unlink()
        file.symlink_to(directory / "absent")
        with self.assertRaises(admission.AdmissionError):
            admission.read_descriptor(self.root, "owner", uid=self.uid)

    def test_shells_parse_and_guard_runs_only_after_admission(self):
        for script in ("runtime-prepare.sh", "user-runtime.sh"):
            subprocess.run(["sh", "-n", str(MODULE.parent / script)], check=True)
        prepare = (MODULE.parent / "runtime-prepare.sh").read_text()
        self.assertLess(prepare.index("runtime-admission.py inspect"), prepare.index("network-guard.sh"))
        runtime = (MODULE.parent / "user-runtime.sh").read_text()
        self.assertLess(runtime.index("runtime-admission.py prepare-directories"), runtime.index("docker compose"))
        self.assertIn("initialize-profile.py", runtime)

    def test_compose_mounts_only_leaf_directory_read_only(self):
        compose = (MODULE.parent / "user-compose.yaml").read_text()
        self.assertIn("LH_ACCOUNT_ID: ${LH_USER_ID}", compose)
        self.assertIn("LH_ACCOUNT_AUTHORITY_FILE: /account-status/.env.authority.json", compose)
        self.assertIn("gateway-state/account-status/${LH_USER_ID}:/account-status:ro", compose)
        self.assertNotIn("gateway-state:/", compose)


if __name__ == "__main__":
    unittest.main()
