#!/bin/sh
# Activate only app-owned runtimes and the account gateway; never other services.
set -eu
umask 077
release=${1:?Usage: activate.sh already-built-release}
defer_rollback=false
if [ "${2:-}" = --defer-rollback ] && [ "$#" -eq 2 ]; then
    defer_rollback=true
elif [ "$#" -ne 1 ]; then
    echo 'Usage: activate.sh already-built-release [--defer-rollback]' >&2
    exit 1
fi
case "$release" in ''|*[!a-zA-Z0-9._-]*) echo 'Invalid release name.' >&2; exit 1 ;; esac
cd /var/www/learnharness
exec 9>.release-update.lock
flock -x 9
docker image inspect "learnharness-personal:$release" >/dev/null
docker image inspect "learnharness-gateway:$release" >/dev/null
# Unit installation is an explicit administrator prerequisite, never a side
# effect of publishing source. Fail before changing any running runtime.
test "$(systemctl show -p LoadState --value learnharness-gateway.service)" = loaded || {
    echo 'Install learnharness-gateway.service before activating this release.' >&2
    exit 1
}
previous=
if [ -f current-release.txt ]; then previous=$(cat current-release.txt); fi
case "$previous" in *[!a-zA-Z0-9._-]*) echo 'Invalid previous release record.' >&2; exit 1 ;; esac
runtimes=$(mktemp /tmp/learnharness-activation.XXXXXX)
trap 'rm -f "$runtimes"' EXIT HUP INT TERM
python3 - <<'PY' > "$runtimes"
import json,re
with open('accounts/users.json') as f: users=json.load(f)['users']
for user in users:
 if not user['enabled']: continue
 identity=user['id'];port=user['upstreamPort']
 assert re.fullmatch('[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?',identity)
 assert (identity=='owner' and port==4109) or (identity!='owner' and 4200<=port<=4299)
 print(identity,port)
PY
activate() {
    target=$1
    while read -r identity port; do
        if ! sh deploy/user-runtime.sh "$identity" "$port" "$target"; then return 1; fi
    done < "$runtimes"
    if ! sudo -n systemctl stop learnharness-gateway.service; then return 1; fi
    if ! LH_RELEASE="$target" docker compose -f deploy/gateway-compose.yaml create --no-build gateway; then return 1; fi
    if ! sudo -n systemctl enable --now learnharness-gateway.service >/dev/null; then return 1; fi
    attempt=0
    while [ "$attempt" -lt 60 ]; do
        health=$(docker inspect learnharness-account-gateway --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}') || return 1
        if [ "$health" = healthy ]; then return 0; fi
        attempt=$((attempt + 1))
        sleep 1
    done
    echo 'Account gateway did not become healthy.' >&2
    return 1
}
if activate "$release"; then
    printf '%s\n' "$release" > .current-release.tmp
    mv .current-release.tmp current-release.txt
else
    if [ "$defer_rollback" = true ]; then
        echo 'Activation failed; rollback is deferred to the explicit profile transaction. No previous image was started.' >&2
    elif [ -n "$previous" ]; then
        echo 'New services did not become healthy; restoring the previous images.' >&2
        activate "$previous"
    fi
    exit 1
fi
