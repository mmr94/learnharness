#!/bin/sh
set -eu
user_id=${1:?Usage: stop-user.sh user-id}
case "$user_id" in ''|*[!a-z0-9-]*) echo 'Invalid user id.' >&2; exit 1 ;; esac
cd /var/www/learnharness
exec 9>.deployment.lock
flock -x 9
sudo -n systemctl disable --now "learnharness-runtime@$user_id.service"
