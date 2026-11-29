#!/bin/sh
set -eu
user_id=${1:?Usage: launch-user.sh id port profile-path}
port=${2:?Usage: launch-user.sh id port profile-path}
profile=${3:?Usage: launch-user.sh id port profile-path}
case "$user_id" in ''|*[!a-z0-9-]*) echo 'Invalid user id.' >&2; exit 1 ;; esac
if [ "$user_id" = owner ]; then expected=/var/www/learnharness/profile
else expected="/var/www/learnharness/profiles/$user_id"
fi
test "$profile" = "$expected" || { echo 'Profile must match the user id.' >&2; exit 1; }
cd /var/www/learnharness
release=${LH_RELEASE:-$(cat current-release.txt)}
sudo -n sh deploy/provision-user-host.sh "$user_id"
exec sh deploy/user-runtime.sh "$user_id" "$port" "$release"
