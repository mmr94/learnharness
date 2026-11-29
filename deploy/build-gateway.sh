#!/bin/sh
# The gateway has a deliberately minimal, secret-free build context.
set -eu
release=${1:?Usage: build-gateway.sh release}
case "$release" in ''|*[!a-zA-Z0-9._-]*) echo 'Invalid release.' >&2; exit 1 ;; esac
if [ "${2:-}" = --from-export ]; then
    script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
    shift 2
    build_node=${NODE_BIN:-/var/www/learnharness/toolchain/node}
    case "$build_node" in /*) ;; *) echo 'NODE_BIN must be an absolute executable path.' >&2; exit 1 ;; esac
    test -x "$build_node" || { echo 'Set NODE_BIN to the deployment Node executable.' >&2; exit 1; }
    exec "$build_node" "$script_dir/build-release.mjs" --from-export --kind gateway --release "$release" "$@"
fi
test "$#" -eq 1 || { echo 'Maintenance requires build-gateway.sh release --from-export with archive/report proofs.' >&2; exit 1; }
cd /var/www/learnharness
source="/var/www/learnharness/releases/$release"
context="/var/www/learnharness/bootstrap/gateway-$release"
test ! -e "$context" || { echo 'Gateway build context already exists.' >&2; exit 1; }
mkdir -p "$context/app" "$context/public"
cp -R "$source/gateway" "$context/gateway"
cp "$source/gateway/Dockerfile" "$context/Dockerfile"
cp "$source/LICENSE" "$context/LICENSE"
cp "$source/app/manifest.ts" "$context/app/manifest.ts"
cp -R "$source/public/icons" "$context/public/icons"
cp "$source/public/learning-sw.js" "$context/public/learning-sw.js"
DOCKER_BUILDKIT=0 docker build --force-rm --memory=1g --memory-swap=1g --cpu-period=100000 --cpu-quota=100000 \
    -t "learnharness-gateway:$release" "$context"
