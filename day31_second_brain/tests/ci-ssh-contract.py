"""Exercise the actual workflow sender and forced-command gate without SSH/sudo."""

import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from textwrap import dedent


ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / '.github/workflows/day31-second-brain.yml'
GATE = ROOT / 'day31_second_brain/infra/ci-access/gate.sh'
SUDO_HANDOFF = 'exec /usr/bin/env -i /usr/bin/sudo -n -- /opt/second-brain/deploy.sh'


def main():
    deploy = WORKFLOW.read_text().split('\n  deploy:\n', 1)[1]
    match = re.search(r'^        run: \|\n((?: {10}[^\n]*\n)+)', deploy, re.M)
    assert match, 'Cannot find the deploy Bash sender'
    sender = dedent(match[1])
    gate = GATE.read_text()
    assert gate.count(SUDO_HANDOFF) == 1, 'Unexpected privileged handoff; update the fixture'
    sha, api, web = 'a' * 40, 'sha256:' + 'b' * 64, 'sha256:' + 'c' * 64
    expected = f'{sha} 123 {api} {web}\nrelease-bot[bot] ghs_synthetic_test\n'

    with tempfile.TemporaryDirectory(prefix='day31-ssh-test-') as name:
        fixtures = Path(name)
        gate_fixture = fixtures / 'gate.sh'
        gate_fixture.write_text(gate.replace(SUDO_HANDOFF, 'exec /bin/cat'))
        ssh = fixtures / 'ssh'
        ssh.write_text(f'#!{sys.executable}\n' + dedent('''\
            import os
            import stat
            import sys
            from pathlib import Path

            options = sys.argv[1:-2]
            destination, command = sys.argv[-2:]
            assert destination == 'day31-ci@day31.invalid', destination
            assert options[-1] == '--' and '-T' in options, options
            assert ['-p', '22'] == options[options.index('-p'):options.index('-p')+2], options
            assert 'StrictHostKeyChecking=yes' in options, options
            assert 'GlobalKnownHostsFile=/dev/null' in options, options
            assert 'ClearAllForwardings=yes' in options and 'IdentityAgent=none' in options, options
            key = Path(options[options.index('-i')+1])
            known = Path(next(x.split('=', 1)[1] for x in options if x.startswith('UserKnownHostsFile=')))
            assert all(stat.S_IMODE(path.stat().st_mode) == 0o600 for path in (key, known))
            assert key.read_text() == 'synthetic-key\\n'
            assert known.read_text() == 'synthetic-known-hosts\\n'
            assert 'GITHUB_TOKEN' not in os.environ and 'VPS_SSH_KEY' not in os.environ
            os.execve('/bin/bash', ['/bin/bash', os.environ['GATE_FIXTURE']],
                      {'SSH_ORIGINAL_COMMAND': command})
            '''))
        ssh.chmod(0o700)
        env = {
            'PATH': f'{fixtures}:{os.defpath}',
            'TMPDIR': str(fixtures),
            'GATE_FIXTURE': str(gate_fixture),
            'VPS_HOST': 'day31.invalid',
            'VPS_USER': 'day31-ci',
            'VPS_SSH_KEY': 'synthetic-key',
            'VPS_KNOWN_HOSTS': 'synthetic-known-hosts',
            'GITHUB_SHA': sha,
            'GITHUB_RUN_NUMBER': '123',
            'GITHUB_ACTOR': 'release-bot[bot]',
            'GITHUB_TOKEN': 'ghs_synthetic_test',
            'API_DIGEST': api,
            'WEB_DIGEST': web,
        }
        result = subprocess.run(['/bin/bash', '-c', sender], env=env, capture_output=True)
        assert result.returncode == 0, result.stderr
        assert result.stdout == expected.encode(), 'Wrong byte sequence reached the gate handoff'
        assert not result.stderr, result.stderr
        assert set(fixtures.iterdir()) == {ssh, gate_fixture}, 'SSH key files were not cleaned up'
        invalid = subprocess.run(['/bin/bash', '-c', sender], env={**env, 'API_DIGEST': api + '\n'},
                                 capture_output=True)
        assert invalid.returncode != 0 and not invalid.stdout, (invalid.returncode, invalid.stdout, invalid.stderr)
    print('Day 31: workflow sender and forced gate agree; exact payload and fail-closed validation verified')


if __name__ == '__main__':
    main()
