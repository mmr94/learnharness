#!/bin/sh
# Keep the profile and select an already-built image. No data is deleted.
set -eu
release=${1:?Usage: deploy/rollback.sh existing-release-tag}
case "$release" in ''|*[!a-zA-Z0-9._-]*) echo 'Invalid release name.' >&2; exit 1 ;; esac
ssh -p 31292 -o BatchMode=yes -o StrictHostKeyChecking=yes mmr@163.172.111.35 \
    "docker image inspect 'learnharness-personal:$release' >/dev/null && sh /var/www/learnharness/deploy/activate.sh '$release'"
