"""Read-only diagnostic transport; never writes or prints the CLI credential."""
import base64
import datetime
import json
import hashlib
import pathlib
import subprocess
import sys
import urllib.parse

sql = sys.argv[1]
hours = int(sys.argv[2]) if len(sys.argv) > 2 else 6
if not sql.lstrip().lower().startswith('select ') or not 1 <= hours <= 24:
    raise SystemExit('Only a bounded SELECT log query is accepted.')
key = subprocess.run(
    ['/usr/bin/security', 'find-generic-password', '-s', 'Supabase CLI', '-a', 'supabase', '-w'],
    capture_output=True, text=True, timeout=15,
)
credential = key.stdout.strip() if key.returncode == 0 else ''
if credential.startswith('go-keyring-base64:'):
    credential = base64.b64decode(credential.split(':', 1)[1]).decode()
if not credential.startswith('sbp_'):
    raise SystemExit('The authorized CLI credential is unavailable.')
end = datetime.datetime.now(datetime.timezone.utc)
start = end - datetime.timedelta(hours=hours)
stamp = lambda value: value.strftime('%Y-%m-%dT%H:%M:%SZ')
params = {'sql': sql, 'iso_timestamp_start': stamp(start), 'iso_timestamp_end': stamp(end)}
url = 'https://api.supabase.com/v1/projects/pgvoixprzecvdrueaxgk/analytics/endpoints/logs?' + urllib.parse.urlencode(params)
result = subprocess.run(
    ['/usr/bin/curl', '--silent', '--show-error', '--max-time', '40', '--config', '-', url],
    input='header = "Authorization: Bearer ' + credential + '"\n',
    capture_output=True, text=True, timeout=45,
)
credential = None
if result.returncode:
    raise SystemExit('Management log request failed: ' + result.stderr[:300])
record = {'project': 'pgvoixprzecvdrueaxgk', 'window_start': stamp(start),
          'window_end': stamp(end), 'sql': sql, 'result': json.loads(result.stdout)}
folder = pathlib.Path(__file__).parent / 'evidence-20261212'
folder.mkdir(mode=0o700, exist_ok=True)
folder.chmod(0o700)
name = end.strftime('%H%M%S') + '-' + hashlib.sha256(sql.encode()).hexdigest()[:10] + '.json'
artifact = folder / name
artifact.write_text(json.dumps(record, indent=2))
artifact.chmod(0o600)
print(json.dumps({'evidence_file': str(artifact), **record}))
