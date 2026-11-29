#!/usr/bin/env python3
"""Idempotent first-run defaults through native HTTP; never performs inference."""
import json
import pathlib
import sys
import urllib.request

port = int(sys.argv[1])
profile = pathlib.Path(sys.argv[2])
assert port == 4109 or 4200 <= port <= 4299
assert profile.is_absolute() and str(profile).startswith('/var/www/learnharness/')
marker = profile / '.core-defaults-initialized'
if marker.exists():
    print('Existing profile defaults preserved.')
    raise SystemExit(0)
origin = f'http://127.0.0.1:{port}'
def request(route, body, method):
    req = urllib.request.Request(origin + route, data=json.dumps(body).encode(), method=method,
        headers={'Content-Type': 'application/json', 'Origin': origin})
    with urllib.request.urlopen(req, timeout=20) as response:
        assert response.status == 200
        return json.load(response)
for plugin in ('flashcards', 'drawing-pad', 'rich-code-blocks'):
    request('/api/plugins/' + plugin, {'enabled': True}, 'PUT')
request('/api/plugins/rich-code-blocks/call',
    {'operation': 'set-family', 'input': {'family': 'technicalDiagrams', 'enabled': True}}, 'POST')
marker.write_text('native-core-defaults-v1\n')
marker.chmod(0o600)
print('Native core defaults initialized; no model was invoked.')
