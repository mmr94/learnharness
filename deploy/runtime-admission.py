#!/usr/bin/env python3
"""Administrator-only admission for one LearnHarness runtime.

The CLI always uses the production root. Pure validation functions accept a
fixture root so tests never need Docker, systemd, or a production profile.
"""
from __future__ import annotations

import argparse
import ipaddress
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys


ROOT = Path("/var/www/learnharness")
USER_ID = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
DESCRIPTOR_KEYS = {
    "LH_USER_ID", "LH_UPSTREAM_PORT", "LH_USER_PROFILE", "LH_USER_NETWORK",
    "LH_USER_IP", "LH_USER_SUBNET", "LH_RELEASE",
}


class AdmissionError(ValueError):
    pass


def require(condition: bool) -> None:
    if not condition:
        raise AdmissionError("Runtime configuration does not match its private account deployment.")


def valid_id(identity: str) -> str:
    require(isinstance(identity, str) and USER_ID.fullmatch(identity) is not None)
    return identity


def paths(root: Path, identity: str) -> tuple[Path, Path]:
    valid_id(identity)
    profile = root / "profile" if identity == "owner" else root / "profiles" / identity
    return profile, root / "gateway-state" / "account-status" / identity


def no_symlink_components(root: Path, target: Path) -> None:
    """Reject existing symlink components without following a profile link."""
    require(root.is_absolute() and target.is_relative_to(root))
    current = root
    components = [root]
    for component in target.relative_to(root).parts:
        current = current / component
        components.append(current)
    for current in components:
        try:
            info = current.lstat()
        except FileNotFoundError:
            continue
        require(stat.S_ISDIR(info.st_mode) and not stat.S_ISLNK(info.st_mode))


def private_directory(root: Path, target: Path, *, create: bool, uid: int) -> None:
    no_symlink_components(root, target)
    if create:
        relative = target.relative_to(root)
        current = root
        for component in relative.parts:
            current = current / component
            try:
                current.mkdir(mode=0o700)
            except FileExistsError:
                pass
            no_symlink_components(root, current)
            info = current.lstat()
            if info.st_uid != uid:
                require(os.geteuid() == 0)
                os.chown(current, uid, uid, follow_symlinks=False)
            os.chmod(current, 0o700, follow_symlinks=False)
    info = target.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == uid)
    require(stat.S_IMODE(info.st_mode) == 0o700)


def prepare_directories(root: Path, identity: str, *, uid: int = 1000) -> None:
    profile, authority = paths(root, identity)
    require(root.is_dir())
    for target in (profile, profile / "data", profile / "materials", authority):
        private_directory(root, target, create=True, uid=uid)
    # There is intentionally no write or seed of .env.authority.json here.


def read_descriptor(root: Path, identity: str, *, uid: int = 1000) -> dict[str, str]:
    valid_id(identity)
    directory = root / "deploy" / "users"
    no_symlink_components(root, directory)
    file = directory / (identity + ".env")
    info = file.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == uid)
    require(stat.S_IMODE(info.st_mode) == 0o600 and info.st_size <= 4096)
    descriptor: dict[str, str] = {}
    for line in file.read_text(encoding="utf-8").splitlines():
        key, separator, value = line.partition("=")
        require(bool(separator) and key in DESCRIPTOR_KEYS and key not in descriptor)
        descriptor[key] = value
    require(set(descriptor) == DESCRIPTOR_KEYS and descriptor["LH_USER_ID"] == identity)
    return descriptor


def validate_container(item: dict, descriptor: dict[str, str], root: Path,
                       identity: str, *, uid: int = 1000) -> str:
    """Validate an inspect result without logging its environment or contents."""
    valid_id(identity)
    require(set(descriptor) == DESCRIPTOR_KEYS and descriptor["LH_USER_ID"] == identity)
    profile, authority = paths(root, identity)
    for target in (profile, authority):
        private_directory(root, target, create=False, uid=uid)
    lease = authority / ".env.authority.json"
    if lease.exists() or lease.is_symlink():
        info = lease.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == uid)
        require(stat.S_IMODE(info.st_mode) == 0o600)
    raw_port = descriptor["LH_UPSTREAM_PORT"]
    require(raw_port.isascii() and raw_port.isdigit())
    port = int(raw_port)
    require((identity == "owner" and port == 4109) or (identity != "owner" and 4200 <= port <= 4299))
    index = 0 if identity == "owner" else port - 4200 + 1
    subnet = ipaddress.ip_network((int(ipaddress.ip_address("172.30.240.0")) + index * 8, 29))
    network = "learnharness-" + identity
    require(descriptor["LH_USER_PROFILE"] == str(profile))
    require(descriptor["LH_USER_NETWORK"] == network)
    require(descriptor["LH_USER_SUBNET"] == str(subnet))
    require(descriptor["LH_USER_IP"] == str(subnet.network_address + 2))
    release = descriptor["LH_RELEASE"]
    require(re.fullmatch(r"[A-Za-z0-9._-]+", release) is not None)
    config, host = item["Config"], item["HostConfig"]
    require(item["Name"] == "/learnharness-user-" + identity)
    require((config.get("Labels") or {}).get("learnharness.user") == identity)
    require(config["Image"] == "learnharness-personal:" + release)
    require(config["User"] in ("node", "1000", "1000:1000"))
    require(config["Entrypoint"] == ["sh", "/app/deploy/entrypoint.sh"])
    require(host["RestartPolicy"]["Name"] == "no" and host["NetworkMode"] == network)
    require(not host.get("Privileged") and host.get("ReadonlyRootfs") is True)
    require(not host.get("CapAdd") and "ALL" in (host.get("CapDrop") or []))
    require("no-new-privileges:true" in (host.get("SecurityOpt") or []))
    require(not host.get("Devices") and not host.get("PidMode"))
    require(host.get("Sysctls", {}).get("net.ipv6.conf.all.disable_ipv6") == "1")
    require(host.get("Sysctls", {}).get("net.ipv6.conf.default.disable_ipv6") == "1")
    require(host["PortBindings"] == {"3000/tcp": [{"HostIp": "127.0.0.1", "HostPort": str(port)}]})
    networks = item["NetworkSettings"]["Networks"]
    require(set(networks) == {network})
    require(networks[network]["IPAMConfig"]["IPv4Address"] == descriptor["LH_USER_IP"])
    expected = {"/profile": (str(profile), True), "/account-status": (str(authority), False)}
    require(len(item["Mounts"]) == len(expected))
    for mount in item["Mounts"]:
        destination = mount["Destination"]
        require(destination in expected)
        source, writable = expected.pop(destination)
        require(mount["Type"] == "bind" and mount["Source"] == source and mount["RW"] is writable)
    require(not expected)
    environment = {}
    for entry in config["Env"]:
        key, separator, value = entry.partition("=")
        require(bool(separator) and key not in environment)
        environment[key] = value
    for key, value in {
        "HOSTNAME": "0.0.0.0", "PORT": "3000", "NEXT_TELEMETRY_DISABLED": "1",
        "LH_ALLOWED_HOSTS": identity + ".learning.mimtech.fr",
        "LH_DATA_DIR": "/profile/data", "LH_AUTH_FILE": "/profile/auth.json",
        "LH_ACCOUNT_ID": identity, "LH_ACCOUNT_AUTHORITY_FILE": "/account-status/.env.authority.json",
    }.items():
        require(environment.get(key) == value)
    return str(subnet)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("prepare-directories", "inspect"))
    parser.add_argument("identity")
    arguments = parser.parse_args()
    try:
        valid_id(arguments.identity)
        if arguments.operation == "prepare-directories":
            prepare_directories(ROOT, arguments.identity)
        else:
            descriptor = read_descriptor(ROOT, arguments.identity)
            result = subprocess.run(
                ["docker", "inspect", "--format", "{{json .}}", "learnharness-user-" + arguments.identity],
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                timeout=15, check=True, text=True,
            )
            print(validate_container(json.loads(result.stdout), descriptor, ROOT, arguments.identity))
    except (AdmissionError, OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError):
        parser.exit(1, "Runtime admission refused: private account configuration is invalid.\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
