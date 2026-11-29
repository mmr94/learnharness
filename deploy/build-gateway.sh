#!/bin/sh
# The gateway has a deliberately minimal, secret-free build context.
set -eu
release=${1:?Usage: build-gateway.sh release}
case "$release" in ''|*[!a-zA-Z0-9._-]*) echo 'Invalid release.' >&2; exit 1 ;; esac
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
DOCKER_BUILDKIT=0 docker build --memory=1g --memory-swap=1g --cpu-period=100000 --cpu-quota=100000 \
    -t "learnharness-gateway:$release" "$context"
