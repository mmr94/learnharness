#!/bin/sh
# A new source directory and image tag for every deployment. No remote deletion.
set -eu
local_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
release=${1:-$(date -u +%Y%m%d-%H%M%S)}
case "$release" in ''|*[!a-zA-Z0-9._-]*) echo 'Invalid release name.' >&2; exit 1 ;; esac
if [ "${2:-}" = --from-export ]; then
    # Server-only reference path: archive/report arguments go to the shared
    # builder. It performs no transfer and never activates a release.
    shift 2
    build_node=${NODE_BIN:-/var/www/learnharness/toolchain/node}
    case "$build_node" in /*) ;; *) echo 'NODE_BIN must be an absolute executable path.' >&2; exit 1 ;; esac
    test -x "$build_node" || { echo 'Set NODE_BIN to the deployment Node executable.' >&2; exit 1; }
    exec "$build_node" "$local_root/deploy/build-release.mjs" --from-export --kind app --release "$release" "$@"
fi
# Historical rsync path, retained for compatibility. It cannot authorize image
# cleanup; immutable export builds use the explicit branch above.
if [ "$#" -gt 2 ]; then echo 'Legacy usage: publish.sh release [--build-only]; maintenance requires --from-export.' >&2; exit 1; fi
build_only=${2:-}
case "$build_only" in ''|--build-only) ;; *) echo 'Usage: publish.sh release [--build-only]' >&2; exit 1 ;; esac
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
    "DOCKER_BUILDKIT=0 docker build --force-rm --memory=6g --memory-swap=6g --cpu-period=100000 --cpu-quota=200000 -t 'learnharness-personal:$release' -f '$remote_source/Dockerfile' '$remote_source'"
if [ "$build_only" = --build-only ]; then
    printf 'Built application release %s; activation is deferred.\n' "$release"
    exit 0
fi
ssh -p 31292 -o BatchMode=yes -o StrictHostKeyChecking=yes "$remote_host" \
    "sh '$remote_root/deploy/build-gateway.sh' '$release'"
ssh -p 31292 -o BatchMode=yes -o StrictHostKeyChecking=yes "$remote_host" \
    "sh '$remote_root/deploy/activate.sh' '$release'"
printf 'Published release %s at https://learning.mimtech.fr\n' "$release"
