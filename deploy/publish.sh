#!/bin/sh
# A new source directory and image tag for every deployment. No remote deletion.
set -eu
local_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
release=${1:-$(date -u +%Y%m%d-%H%M%S)}
build_only=${2:-}
case "$build_only" in ''|--build-only) ;; *) echo 'Usage: publish.sh release [--build-only]' >&2; exit 1 ;; esac
case "$release" in ''|*[!a-zA-Z0-9._-]*) echo 'Invalid release name.' >&2; exit 1 ;; esac
remote_root=/var/www/learnharness
remote_source="$remote_root/releases/$release"
remote_host=mmr@163.172.111.35

ssh -p 31292 -o BatchMode=yes -o StrictHostKeyChecking=yes "$remote_host" \
    "test ! -e '$remote_source' && mkdir -p '$remote_source'"
rsync -az --safe-links \
    --exclude='.git/' --exclude='node_modules/' --exclude='.next/' \
    --exclude='data/' --exclude='profile/' --exclude='private/' \
    --exclude='acme/' --exclude='backups/' --exclude='.env*' \
    --exclude='auth.json*' --exclude='*-credentials.json*' \
    --exclude='users.json*' --exclude='/accounts/' --exclude='/profiles/' \
    --exclude='/gateway-state/' --exclude='/toolchain/' \
    --exclude='/sessions.json' --exclude='/sessions.json.*' \
    --exclude='/handoffs.json' --exclude='/handoffs.json.*' \
    --exclude='/deploy/users/' --exclude='/deploy/user-hosts/' \
    --exclude='*.log' --exclude='*.tsbuildinfo' --exclude='.DS_Store' \
    --exclude='/.fresh-data/' --exclude='/.memory/' \
    --exclude='/real-data-extraction/' --exclude='/dist/' \
    --exclude='/core-plugins/' --exclude='/.core-plugins-*/' \
    --exclude='/public/plugin-authoring/' --exclude='.sdk/' \
    --exclude='/plugins/*/dist/' \
    -e 'ssh -p 31292 -o BatchMode=yes -o StrictHostKeyChecking=yes' \
    "$local_root/" "$remote_host:$remote_source/"

# Build before changing the running service. A failed build leaves it untouched.
ssh -p 31292 -o BatchMode=yes -o StrictHostKeyChecking=yes "$remote_host" \
    "DOCKER_BUILDKIT=0 docker build --memory=6g --memory-swap=6g --cpu-period=100000 --cpu-quota=200000 -t 'learnharness-personal:$release' -f '$remote_source/Dockerfile' '$remote_source'"
if [ "$build_only" = --build-only ]; then
    printf 'Built application release %s; activation is deferred.\n' "$release"
    exit 0
fi
ssh -p 31292 -o BatchMode=yes -o StrictHostKeyChecking=yes "$remote_host" \
    "sh '$remote_root/deploy/build-gateway.sh' '$release'"
ssh -p 31292 -o BatchMode=yes -o StrictHostKeyChecking=yes "$remote_host" \
    "sh '$remote_root/deploy/activate.sh' '$release'"
printf 'Published release %s at https://learning.mimtech.fr\n' "$release"
