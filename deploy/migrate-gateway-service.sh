#!/bin/sh
# Explicit one-time migration of the existing gateway only. No app restart.
set -eu
umask 077
cd /var/www/learnharness
exec 9>.release-update.lock
flock -x 9
exec 8>.deployment.lock
flock -x 8
test "$(systemctl show -p LoadState --value learnharness-gateway.service)" = loaded || {
    echo 'Install learnharness-gateway.service before its explicit migration.' >&2
    exit 1
}
release=$(cat current-release.txt)
case "$release" in ''|*[!a-zA-Z0-9._-]*) echo 'Invalid active release record.' >&2; exit 1 ;; esac
docker image inspect "learnharness-gateway:$release" >/dev/null
test "$(docker inspect learnharness-account-gateway --format '{{.Config.Image}}')" = "learnharness-gateway:$release" || {
    echo 'Active release and existing gateway image disagree; migration did not change the container.' >&2
    exit 1
}
# Admit either an already-managed gateway or the exact legacy Compose service.
# Do not stop a name collision belonging to another application.
if ! sh deploy/gateway-prepare.sh >/dev/null 2>&1; then
    python3 -I -c '
import json,subprocess,sys
try:
    item=json.loads(subprocess.check_output(["docker", "inspect", "--format", "{{json .}}", "learnharness-account-gateway"], stderr=subprocess.DEVNULL))
    config=item["Config"]; host=item["HostConfig"]
    labels=config.get("Labels") or {}
    assert item["Name"] == "/learnharness-account-gateway"
    assert labels.get("com.docker.compose.project") == "learnharness-accounts"
    assert labels.get("com.docker.compose.service") == "gateway"
    assert config["Image"] == "learnharness-gateway:" + sys.argv[1]
    assert config["Cmd"] == ["node", "gateway/server.mjs"] and config["User"] == "node"
    assert host["RestartPolicy"]["Name"] == "unless-stopped"
    assert host["NetworkMode"] == "host"
    assert host.get("ReadonlyRootfs") is True and not host.get("Privileged")
    assert not host.get("CapAdd") and "ALL" in (host.get("CapDrop") or [])
    assert "no-new-privileges:true" in (host.get("SecurityOpt") or [])
    expected={"/accounts": ("/var/www/learnharness/accounts", False),
              "/state": ("/var/www/learnharness/gateway-state", True)}
    assert len(item["Mounts"]) == len(expected)
    for mount in item["Mounts"]:
        source,writable=expected.pop(mount["Destination"])
        assert mount["Type"] == "bind" and mount["Source"] == source and mount["RW"] is writable
    assert not expected
except (AssertionError,AttributeError,KeyError,OSError,TypeError,ValueError,subprocess.SubprocessError):
    sys.stderr.write("Gateway migration refused: the existing container is not the expected legacy service.\n")
    sys.exit(1)
' "$release"
fi
admitted=false
cleanup() {
    if [ "$admitted" != true ]; then
        sudo -n systemctl stop learnharness-gateway.service >/dev/null 2>&1 || true
        docker stop -t 20 learnharness-account-gateway >/dev/null 2>&1 || true
        echo 'Gateway migration failed; only the verified gateway was stopped. Its private state is preserved. Repair the configuration and rerun migration.' >&2
    fi
}
trap cleanup EXIT
trap 'exit 130' HUP INT
trap 'exit 143' TERM
sudo -n systemctl stop learnharness-gateway.service
LH_RELEASE="$release" docker compose -f deploy/gateway-compose.yaml create --no-build gateway
sudo -n systemctl enable --now learnharness-gateway.service >/dev/null
attempt=0
while [ "$attempt" -lt 60 ]; do
    health=$(docker inspect learnharness-account-gateway --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}')
    if [ "$health" = healthy ]; then
        admitted=true
        printf 'Gateway service is healthy on the unchanged release %s; no app runtime was restarted.\n' "$release"
        exit 0
    fi
    attempt=$((attempt + 1))
    sleep 1
done
echo 'Account gateway did not become healthy.' >&2
exit 1
