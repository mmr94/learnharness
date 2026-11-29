#!/bin/sh
# Called by the per-runtime systemd unit before starting a container.
set -eu
user_id=${1:?Usage: runtime-prepare.sh user-id}
case "$user_id" in ''|*[!a-z0-9-]*) echo 'Invalid user id.' >&2; exit 1 ;; esac
cd /var/www/learnharness
name="learnharness-user-$user_id"
test "$(docker inspect "$name" --format '{{index .Config.Labels "learnharness.user"}}')" = "$user_id" || { echo 'Refusing an unowned container.' >&2; exit 1; }
test "$(docker inspect "$name" --format '{{.HostConfig.RestartPolicy.Name}}')" = no || { echo 'Runtime must not auto-start before its guard.' >&2; exit 1; }
subnet=$(awk -F= '$1 == "LH_USER_SUBNET" {print $2}' "deploy/users/$user_id.env")
test -n "$subnet" || { echo 'Missing runtime subnet.' >&2; exit 1; }
exec sh deploy/network-guard.sh "$subnet"
