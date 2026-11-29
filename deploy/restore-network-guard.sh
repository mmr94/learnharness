#!/bin/sh
set -eu
registry=/var/www/learnharness/private/network-subnets.txt
test -f "$registry" || exit 0
while IFS= read -r subnet; do
    test -n "$subnet" || continue
    sh /var/www/learnharness/deploy/network-guard.sh "$subnet"
done < "$registry"
