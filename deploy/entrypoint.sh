#!/bin/sh
set -eu
umask 077
test -d /profile/data || mkdir -p /profile/data
exec node server.js
