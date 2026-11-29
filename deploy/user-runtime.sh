#!/bin/sh
# Explicit administrator action on the server; never called by the web gateway.
set -eu
umask 077
user_id=${1:?Usage: user-runtime.sh user-id upstream-port image-release}
port=${2:?Usage: user-runtime.sh user-id upstream-port image-release}
release=${3:?Usage: user-runtime.sh user-id upstream-port image-release}
python3 -c 'import re,sys; sys.exit(0 if re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", sys.argv[1]) else 1)' "$user_id" || { echo 'Invalid user id.' >&2; exit 1; }
case "$release" in ''|*[!a-zA-Z0-9._-]*) echo 'Invalid release.' >&2; exit 1 ;; esac
case "$port" in
    4109) test "$user_id" = owner || { echo '4109 is reserved for owner.' >&2; exit 1; }; index=0 ;;
    42[0-9][0-9]) test "$user_id" != owner || { echo 'Owner must keep port 4109.' >&2; exit 1; }; index=$((port - 4200 + 1)) ;;
    *) echo 'Port must be 4109 (owner) or 4200–4299.' >&2; exit 1 ;;
esac
cd /var/www/learnharness
exec 9>.deployment.lock
flock -x 9
docker image inspect "learnharness-personal:$release" >/dev/null
subnet=$(python3 - "$index" <<'PY'
import ipaddress, sys
base = int(ipaddress.ip_address('172.30.240.0')) + int(sys.argv[1]) * 8
print(str(ipaddress.ip_address(base)) + '/29')
PY
)
runtime_ip=$(python3 - "$subnet" <<'PY'
import ipaddress, sys
print(ipaddress.ip_network(sys.argv[1]).network_address + 2)
PY
)
network="learnharness-$user_id"
if ! docker network inspect "$network" >/dev/null 2>&1; then
    ip -j -4 route show | python3 -c 'import ipaddress,json,sys; requested=ipaddress.ip_network(sys.argv[1]); routes=json.load(sys.stdin); conflicts=[r["dst"] for r in routes if r.get("dst") not in (None,"default") and requested.overlaps(ipaddress.ip_network(r["dst"],strict=False))]; assert not conflicts, "Subnet collides with an existing host route"' "$subnet"
    docker network create --driver bridge --subnet "$subnet" \
        --opt com.docker.network.bridge.enable_icc=false \
        --label learnharness.user="$user_id" "$network" >/dev/null
fi
actual_subnet=$(docker network inspect "$network" --format '{{(index .IPAM.Config 0).Subnet}}')
test "$actual_subnet" = "$subnet" || { echo 'Existing network has a different subnet.' >&2; exit 1; }
test "$(docker network inspect "$network" --format '{{index .Labels "learnharness.user"}}')" = "$user_id" || { echo 'Existing network is not owned by this user runtime.' >&2; exit 1; }
test "$(docker network inspect "$network" --format '{{.EnableIPv6}}')" = false || { echo 'IPv6 must remain disabled.' >&2; exit 1; }
sudo -n sh deploy/network-guard.sh "$subnet"
if [ "$user_id" = owner ]; then profile=/var/www/learnharness/profile
else profile="/var/www/learnharness/profiles/$user_id"
fi
# This creates only private directories. The gateway alone issues authority files.
python3 deploy/runtime-admission.py prepare-directories "$user_id"
mkdir -p deploy/users
cat > "deploy/users/.$user_id.env.tmp" <<EOF
LH_USER_ID=$user_id
LH_UPSTREAM_PORT=$port
LH_USER_PROFILE=$profile
LH_USER_NETWORK=$network
LH_USER_IP=$runtime_ip
LH_USER_SUBNET=$subnet
LH_RELEASE=$release
EOF
mv "deploy/users/.$user_id.env.tmp" "deploy/users/$user_id.env"
sudo -n systemctl stop "learnharness-runtime@$user_id.service" || true
docker compose --env-file "deploy/users/$user_id.env" -f deploy/user-compose.yaml create --no-build app
admitted=false
cleanup() {
    if [ "$admitted" != true ]; then
        sudo -n systemctl disable --now "learnharness-runtime@$user_id.service" >/dev/null 2>&1 || true
    fi
}
trap cleanup EXIT
trap 'exit 130' HUP INT
trap 'exit 143' TERM
sudo -n systemctl enable --now "learnharness-runtime@$user_id.service" >/dev/null
attempt=0
while [ "$attempt" -lt 60 ]; do
    health=$(docker inspect "learnharness-user-$user_id" --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}')
    if [ "$health" = healthy ]; then
        python3 deploy/initialize-profile.py "$port" "$profile"
        admitted=true
        printf 'User runtime %s is healthy on localhost:%s\n' "$user_id" "$port"
        exit 0
    fi
    attempt=$((attempt + 1))
    sleep 1
done
echo 'Runtime did not become healthy; it remains stopped.' >&2
exit 1
