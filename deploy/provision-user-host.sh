#!/bin/sh
# Explicit server administrator action; one certificate per registered origin.
set -eu
user_id=${1:?Usage: provision-user-host.sh user-id}
case "$user_id" in ''|*[!a-z0-9-]*) echo 'Invalid user id.' >&2; exit 1 ;; esac
host="$user_id.learning.mimtech.fr"
cd /var/www/learnharness
exec 7>.certificate-provision.lock
flock -x 7
getent ahostsv4 "$host" | awk '{print $1}' | grep -qx 163.172.111.35 || { echo 'User origin does not resolve to this server.' >&2; exit 1; }
certbot certonly --webroot -w /var/www/learnharness/acme -d "$host" --cert-name "$host" \
    --non-interactive --agree-tos --register-unsafely-without-email --keep-until-expiring
mkdir -p deploy/user-hosts
file="deploy/user-hosts/$user_id.conf"
cat > "$file.tmp" <<EOF
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name $host;
    ssl_certificate /etc/letsencrypt/live/$host/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/$host/privkey.pem;
    include /var/www/learnharness/deploy/nginx-user-common.conf;
}
EOF
mv "$file.tmp" "$file"
install -o root -g root -m 644 "$file" "/etc/nginx/sites-available/learning-user-$user_id.conf"
if [ ! -e "/etc/nginx/sites-enabled/learning-user-$user_id.conf" ]; then
    ln -s "/etc/nginx/sites-available/learning-user-$user_id.conf" "/etc/nginx/sites-enabled/learning-user-$user_id.conf"
fi
nginx -t
systemctl reload nginx
printf 'HTTPS origin prepared: https://%s\n' "$host"
