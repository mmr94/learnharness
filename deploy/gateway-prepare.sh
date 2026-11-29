#!/bin/sh
# Admission for this gateway only. Never inspect or start another container.
set -eu
# Isolated mode ignores external PYTHONOPTIMIZE and module search overrides.
python3 -I -c '
import json,re,subprocess,sys
try:
    item=json.loads(subprocess.check_output(["docker", "inspect", "--format", "{{json .}}", "learnharness-account-gateway"], stderr=subprocess.DEVNULL))
    config=item["Config"]; host=item["HostConfig"]
    labels=config.get("Labels") or {}
    release=labels.get("learnharness.release", "")
    assert item["Name"] == "/learnharness-account-gateway"
    assert labels.get("learnharness.gateway") == "accounts"
    assert re.fullmatch("[A-Za-z0-9._-]+", release)
    assert config["Image"] == "learnharness-gateway:" + release
    assert config["User"] in ("node", "1000", "1000:1000")
    assert config["Cmd"] == ["node", "gateway/server.mjs"]
    assert config.get("Entrypoint") == ["docker-entrypoint.sh"]
    assert host["RestartPolicy"]["Name"] == "no"
    assert host["NetworkMode"] == "host"
    assert not host.get("Privileged") and host.get("ReadonlyRootfs") is True
    assert not host.get("CapAdd") and "ALL" in (host.get("CapDrop") or [])
    assert "no-new-privileges:true" in (host.get("SecurityOpt") or [])
    assert not host.get("Devices") and not host.get("PidMode")
    assert not host.get("PortBindings")
    assert set(host.get("Tmpfs") or {}) == {"/tmp"}
    expected={"/accounts": ("/var/www/learnharness/accounts", False),
              "/state": ("/var/www/learnharness/gateway-state", True)}
    mounts=item["Mounts"]
    assert len(mounts) == len(expected)
    for mount in mounts:
        source,writable=expected.pop(mount["Destination"])
        assert mount["Type"] == "bind" and mount["Source"] == source
        assert mount["RW"] is writable
    assert not expected
    environment={}
    for entry in config["Env"]:
        key,separator,value=entry.partition("=")
        assert separator and key not in environment
        environment[key]=value
    assert set(environment) <= {"PATH", "NODE_VERSION", "YARN_VERSION", "NODE_ENV",
        "LH_GATEWAY_PORT", "LH_PUBLIC_ORIGIN", "LH_USERS_FILE", "LH_SESSIONS_FILE", "LH_ACCOUNT_STATUS_DIR"}
    assert environment.get("LH_ACCOUNT_STATUS_DIR", "/state/account-status") == "/state/account-status"
    for key,value in {"NODE_ENV":"production", "LH_GATEWAY_PORT":"4110",
        "LH_PUBLIC_ORIGIN":"https://learning.mimtech.fr",
        "LH_USERS_FILE":"/accounts/users.json", "LH_SESSIONS_FILE":"/state/sessions.json"}.items():
        assert environment.get(key) == value
except (AssertionError,AttributeError,KeyError,OSError,TypeError,ValueError,subprocess.SubprocessError):
    sys.stderr.write("Gateway admission refused: container configuration does not match its private deployment.\n")
    sys.exit(1)
'
