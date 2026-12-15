#!/usr/bin/env bash
# Standalone regression test: no real Docker daemon, SSH, credentials, or network.
set -euo pipefail
project=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
exec python3 - "$project" <<'PY'
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

project = Path(sys.argv[1])
sha1, sha2 = 'a' * 40, 'b' * 40
manual = 'tasks-551ad3038fb6'
digest = lambda char: 'sha256:' + char * 64
token = 'ghs_test_not_a_secret'

mock = r'''
import base64
import json
import os
from pathlib import Path
import sys

root = Path(os.environ['TEST_ROOT'])
statefile = root / 'state.json'
state = json.loads(statefile.read_text())
tool = Path(sys.argv[0]).name
args = sys.argv[1:]
version = state['version']
sha, run, api, web = state['request']
repo = 'ghcr.io/ilyalivingstone/ai-advent-challenge-10'
dig = lambda char: 'sha256:' + char * 64
baseline = 'tasks-551ad3038fb6'
cids = {service: char * 64 for service, char in zip(('api', 'web', 'db', 'caddy'), '1234')}
local = {'api': dig('1'), 'web': dig('2'), 'db': dig('3'), 'caddy': dig('4')}
images = {'second-brain-api:local': (baseline, local['api']), 'second-brain-web:local': (baseline, local['web'])}
active = {}
for release, a, w, a_id, w_id in [('a'*40, 'a', 'b', '5', '6'), ('b'*40, 'c', 'd', '7', '8')]:
    images[f'{repo}/api@{dig(a)}'] = (release, dig(a_id))
    images[f'{repo}/web@{dig(w)}'] = (release, dig(w_id))
    active[release] = {'api': dig(a_id), 'web': dig(w_id)}

def log(*msg):
    with (root / 'trace').open('a') as trace:
        print(*msg, file=trace)

if tool in ('flock', 'sleep'):
    sys.exit(0)
if tool == 'curl':
    assert args[0] == '-q' and args[args.index('--resolve') + 1] == 'brain.invalid:443:127.0.0.1'
    route = args[-1]
    shown = 'wrong-version' if state.get('bad_version') == version and route.endswith('/release.txt') else version
    print(shown if route.endswith('/release.txt') else json.dumps({'status': 'UP', 'version': shown}))
    sys.exit(0)
if args[0] == '--config':
    assert args[2:6] == ['pull', '--quiet', '--platform', 'linux/amd64']
    config = Path(args[1]) / 'config.json'
    assert config.stat().st_mode & 0o777 == 0o600
    auth = json.loads(config.read_text())['auths']['ghcr.io']['auth']
    assert base64.b64decode(auth) == b'fixture-bot[bot]:ghs_test_not_a_secret'
    assert args[6] in [f'{repo}/api@{api}', f'{repo}/web@{web}']
    log('pull', args[6])
    log('auth_dir', config.parent)
    sys.exit(0)
if args[:2] == ['image', 'inspect']:
    ref = args[-1]
    revision, image = images[ref]
    if state.get('bad_baseline') and ref == 'second-brain-api:local':
        image = dig('9')
    if 'Config.Labels' in args[3]:
        if state.get('bad_label') == revision:
            revision = 'wrong'
        print(revision, 'https://github.com/IlyaLivingstone/ai-advent-challenge-10')
    elif 'RepoDigests' in args[3]:
        print(ref)
    else:
        print('linux/amd64', image)
    sys.exit(0)
if args[0] == 'inspect':
    service = next(k for k, v in cids.items() if args[-1] == v)
    image = active.get(version, local).get(service, local[service])
    config_dir = root / 'bootstrap'
    print('|'.join((args[-1], image, 'running', 'healthy', 'second-brain', service, str(config_dir), str(config_dir / 'compose.yaml'))))
    sys.exit(0)
assert args[:4] == ['compose', '--project-name', 'second-brain', '--env-file']
assert args[4:8] == [str(root / 'bootstrap/.env'), '-f', str(root / 'bootstrap/compose.yaml'), '--env-file']
values = dict(line.split('=', 1) for line in Path(args[8]).read_text().splitlines())
assert set(values) == {'BRAIN_VERSION', 'API_IMAGE', 'WEB_IMAGE'}
use = values['BRAIN_VERSION']
assert images[values['API_IMAGE']][0] == use and images[values['WEB_IMAGE']][0] == use
args = args[9:]
if args == ['config', '--quiet']:
    sys.exit(0)
if args[:2] == ['ps', '-q']:
    print(cids[args[2]])
    sys.exit(0)
if args[:4] == ['exec', '-T', 'db', 'pg_dump']:
    log('backup', use)
    sys.exit(1) if state.get('bad_dump') else print('fake disposable backup')
    sys.exit(0)
if args == ['exec', '-T', 'db', 'pg_restore', '--list']:
    assert sys.stdin.read() == 'fake disposable backup\n'
    log('validated', use)
    sys.exit(0)
assert args == ['up', '-d', '--no-deps', '--no-build', '--pull', 'never', '--force-recreate', '--wait', '--wait-timeout', '240', 'api', 'web'], args
log('up', use)
state['version'] = use
statefile.write_text(json.dumps(state))
sys.exit(1 if state.get('bad_up') == use else 0)
'''

with tempfile.TemporaryDirectory(prefix='day31-deploy-smoke-') as name:
    root = Path(name).resolve()
    for sub in ('bin', 'infra', 'bootstrap/infra'):
        (root / sub).mkdir(parents=True, exist_ok=True)
    for file in ('deploy.sh', 'infra/compose.sh', 'infra/backup.sh', 'compose.yaml', 'infra/Caddyfile'):
        src = project / file if not file.startswith('deploy') else project / 'infra' / file
        dst = root / 'bootstrap' / file if file in ('compose.yaml', 'infra/Caddyfile') else root / file
        shutil.copyfile(src, dst)
    (root / 'site-host').write_text('brain.invalid\n')
    (root / 'repository').write_text('ilyalivingstone/ai-advent-challenge-10\n')
    (root / 'bootstrap/.env').write_text('POSTGRES_PASSWORD=test-only\nBRAIN_INVITE=test-only\n')
    (root / 'runtime-env-path').write_text(str(root / 'bootstrap/.env') + '\n')
    baseline = root / 'baseline'
    current = root / 'current'
    statefile = root / 'state.json'
    trace = root / 'trace'
    executable = root / 'bin/mock'
    executable.write_text('#!' + sys.executable + '\n' + mock)
    executable.chmod(0o700)
    for tool in ('docker', 'curl', 'flock', 'sleep'):
        (root / 'bin' / tool).symlink_to('mock')
    env = dict(os.environ, PATH=str(root / 'bin') + os.pathsep + os.environ['PATH'], TEST_ROOT=str(root))

    def attempt(number, *, ok=False, release=sha1, payload=None, **state):
        a, w = ('a', 'b') if release == sha1 else ('c', 'd')
        first = f'{release} {number} {digest(a)} {digest(w)}\n'
        request = first + f'fixture-bot[bot] {token}\n'
        old = json.loads(statefile.read_text())['version'] if statefile.exists() else manual
        statefile.write_text(json.dumps(dict(version=old, request=[release, number, digest(a), digest(w)], **state)))
        trace.write_text('')
        result = subprocess.run(['bash', str(root / 'deploy.sh')], input=request if payload is None else payload(request),
                                env=env, capture_output=True, text=True, timeout=90)
        output = result.stdout + result.stderr
        assert token not in output, 'credential printed by deploy'
        assert (result.returncode == 0) == ok, (number, result.returncode, output, trace.read_text())
        logs = trace.read_text().splitlines()
        for line in logs:
            if line.startswith('auth_dir '):
                assert not Path(line.split(' ', 1)[1]).exists(), 'credential file left after deploy'
        return logs, output

    def expect_no_switch(logs):
        assert not any(line.startswith('up ') for line in logs), logs
        assert not current.exists(), 'current published before successful verification'

    expect_no_switch(attempt(1, payload=lambda s: s + 'extra\n')[0])
    expect_no_switch(attempt(1, payload=lambda s: s[:-1])[0])
    expect_no_switch(attempt(1, payload=lambda s: s.replace(token, '\x00' + token))[0])
    logs, out = attempt(1)
    assert not logs and 'No attested baseline' in out, (logs, out)
    baseline.write_text(f'{manual} {digest("1")} {digest("2")}\n')
    logs, out = attempt(1, bad_baseline=True)
    assert not logs and 'Baseline image references' in out, (logs, out)
    logs, out = attempt(1, bad_version=manual)
    assert not logs and 'does not match the recorded' in out, (logs, out)
    logs, out = attempt(1, bad_label=sha1)
    expect_no_switch(logs)
    assert 'API image digest, platform, source or revision mismatch' in out
    logs, out = attempt(1, bad_dump=True)
    expect_no_switch(logs)
    assert 'Fresh database backup failed' in out
    logs, out = attempt(1, bad_version=sha1)
    assert logs[-4:] == [f'backup {manual}', f'validated {manual}', f'up {sha1}', f'up {manual}'], logs
    assert f'rolled back application to {manual}' in out and not current.exists()
    assert json.loads(statefile.read_text())['version'] == manual
    logs, out = attempt(1, bad_up=sha1)
    assert logs[-2:] == [f'up {sha1}', f'up {manual}'] and 'Candidate did not start' in out
    assert not current.exists()
    logs, out = attempt(1, ok=True)
    assert logs[-3:] == [f'backup {manual}', f'validated {manual}', f'up {sha1}']
    first = current.read_text()
    assert first.startswith(f'{sha1} 1 {sha1}.')
    logs, out = attempt(1, ok=True)
    assert not logs and 'skip' in out and current.read_text() == first
    logs, out = attempt(2, release=sha2, bad_version=sha2)
    assert logs[-4:] == [f'backup {sha1}', f'validated {sha1}', f'up {sha2}', f'up {sha1}']
    assert f'rolled back application to {sha1}' in out and current.read_text() == first
    logs, out = attempt(2, release=sha2, ok=True)
    assert logs[-3:] == [f'backup {sha1}', f'validated {sha1}', f'up {sha2}']
    second = current.read_text()
    assert second.startswith(f'{sha2} 2 {sha2}.')
    logs, out = attempt(1, ok=True)
    assert not logs and 'skip' in out and current.read_text() == second
    print('Day31 deploy smoke: input rejection, baseline proof, backup, first rollback, prior CI rollback, success and repeat passed.')
PY
