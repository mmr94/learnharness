#!/bin/sh
# Called by the per-runtime systemd unit before starting a container.
set -eu
user_id=${1:?Usage: runtime-prepare.sh user-id}
cd /var/www/learnharness
# Admission checks the account-specific mounts before any container can start.
subnet=$(python3 deploy/runtime-admission.py inspect "$user_id")
exec sh deploy/network-guard.sh "$subnet"
