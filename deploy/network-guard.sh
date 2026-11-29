#!/bin/sh
# Server root only. Touch only LearnHarness chains and their scoped jumps.
set -eu
subnet=${1:?Usage: network-guard.sh learnharness-subnet}
case "$subnet" in 172.30.24[0-3].[0-9]*/29) ;; *) echo 'Refusing an unrelated subnet.' >&2; exit 1 ;; esac
python3 - "$subnet" <<'PY'
import ipaddress, sys
network = ipaddress.ip_network(sys.argv[1], strict=True)
assert network.subnet_of(ipaddress.ip_network('172.30.240.0/22')) and network.prefixlen == 29
PY
exec 8>/var/www/learnharness/.network-guard.lock
flock -x 8
private=/var/www/learnharness/private
marker="$private/network-guard-owner"
if [ ! -f "$marker" ]; then
    if iptables -w -S LH-USER-EGRESS >/dev/null 2>&1 || iptables -w -S LH-USER-HOST >/dev/null 2>&1; then
        echo 'Refusing to overwrite pre-existing, unowned LearnHarness firewall chains.' >&2
        exit 1
    fi
else
    test "$(cat "$marker")" = learnharness-network-guard-v1 || { echo 'Invalid firewall ownership marker.' >&2; exit 1; }
fi
iptables -w -N DOCKER-USER 2>/dev/null || iptables -w -S DOCKER-USER >/dev/null
rules=$(mktemp /run/learnharness-guard.XXXXXX)
trap 'rm -f "$rules"' EXIT HUP INT TERM
{
    printf '%s\n' '*filter' ':LH-USER-EGRESS - [0:0]' ':LH-USER-HOST - [0:0]'
    printf '%s\n' '-F LH-USER-EGRESS' '-F LH-USER-HOST'
    printf '%s\n' '-A LH-USER-EGRESS -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN'
    for destination in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 198.18.0.0/15 224.0.0.0/4 240.0.0.0/4 163.172.111.35/32; do
        printf '%s\n' "-A LH-USER-EGRESS -d $destination -j REJECT"
    done
    # Current aliases are included too. The known public address above is
    # protected even when this service runs before addresses are configured.
    for address in $(ip -4 -o addr show scope global | awk '{split($4, item, "/"); print item[1]}'); do
        printf '%s\n' "-A LH-USER-EGRESS -d $address/32 -j REJECT"
    done
    for resolver in 1.1.1.1 8.8.8.8; do
        printf '%s\n' "-A LH-USER-EGRESS -p udp -d $resolver --dport 53 -j RETURN"
        printf '%s\n' "-A LH-USER-EGRESS -p tcp -d $resolver --dport 53 -j RETURN"
    done
    printf '%s\n' '-A LH-USER-EGRESS -p tcp --dport 443 -j RETURN' '-A LH-USER-EGRESS -j REJECT'
    printf '%s\n' '-A LH-USER-HOST -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN' '-A LH-USER-HOST -j REJECT'
    printf '%s\n' COMMIT
} > "$rules"
# A single filter-table transaction avoids an empty-chain exposure window.
# --noflush preserves every unrelated firewall rule and Docker chain.
iptables-restore -w --noflush < "$rules"
if [ ! -f "$marker" ]; then
    (umask 077; printf '%s\n' learnharness-network-guard-v1 > "$marker")
fi
iptables -w -C DOCKER-USER -s "$subnet" -j LH-USER-EGRESS 2>/dev/null || iptables -w -I DOCKER-USER 1 -s "$subnet" -j LH-USER-EGRESS
iptables -w -C INPUT -s "$subnet" -j LH-USER-HOST 2>/dev/null || iptables -w -I INPUT 1 -s "$subnet" -j LH-USER-HOST
# Durable admission registry, replaced atomically. No account secrets are stored.
registry_tmp=$(mktemp "$private/.network-subnets.XXXXXX")
{
    if [ -f "$private/network-subnets.txt" ]; then cat "$private/network-subnets.txt"; fi
    printf '%s\n' "$subnet"
} | sort -u > "$registry_tmp"
chmod 600 "$registry_tmp"
mv "$registry_tmp" "$private/network-subnets.txt"
printf 'LearnHarness guard active for %s\n' "$subnet"
