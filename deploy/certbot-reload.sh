#!/bin/sh
set -eu
case " ${RENEWED_DOMAINS:-} " in
    *' learning.mimtech.fr '*|*'.learning.mimtech.fr '*) nginx -t && systemctl reload nginx ;;
esac
