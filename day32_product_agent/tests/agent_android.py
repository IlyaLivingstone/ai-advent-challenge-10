#!/usr/bin/env python3
"""Run exact-text day-32 scenario in the local Android API 34 emulator, from its sign-in screen."""
import json
import os
import subprocess
import sys
from pathlib import Path

from agent_fixture import NOTE


ROOT = Path(__file__).resolve().parents[1]
WORK = ROOT / '.gradle-local' / 'agent-ui-driver'
SDK = Path(os.environ.get('ANDROID_SDK_ROOT', Path.home() / 'Library/Android/sdk'))
ADB = ['adb', '-s', 'emulator-5562']
REMOTE = '/data/local/tmp/day32-agent-ui.dex'


def run(args):
    subprocess.run(args, check=True, stdout=subprocess.DEVNULL)


def main():
    data = json.loads((WORK.parent / 'agent-qa-ui.json').read_text(encoding='utf-8'))
    WORK.mkdir(exist_ok=True)
    jar = SDK / 'platforms/android-34/android.jar'
    run(['javac', '--release', '17', '-classpath', str(jar), '-d', str(WORK), str(ROOT / 'tests/AgentUi.java')])
    run([str(SDK / 'build-tools/34.0.0/d8'), '--min-api', '34', '--lib', str(jar), '--output', str(WORK),
         str(WORK / 'AgentUi.class')])
    run(ADB + ['reverse', 'tcp:8032', 'tcp:8032'])
    run(ADB + ['push', str(WORK / 'classes.dex'), REMOTE])
    run(ADB + ['shell', 'chmod', '444', REMOTE])
    run(ADB + ['shell', 'am', 'start', '-W', '-n', 'brain.mobile.local32/brain.mobile.MainActivity'])
    commands = [('set', '0', 'http://127.0.0.1:8032/'), ('set', '1', data['email']),
                ('set', '2', data['password']), ('click', 'Войти'), ('click', 'Чат'),
                ('set', '0', data['question']), ('see', data['question']), ('click', 'Спросить агента'),
                ('see', data['expected']), ('prefix', 'Выполнено · search_notes:'),
                ('prefix', 'Выполнено · count_tasks:'), ('click-prefix', 'Маяк'), ('see', NOTE)]
    script = ''.join('\t'.join(command) + '\n' for command in commands)
    result = subprocess.run(ADB + ['shell', '-T', f'CLASSPATH={REMOTE}', 'app_process', '/system/bin', 'AgentUi'],
                            capture_output=True, input=script.encode(), timeout=140)
    passed = sum(line.startswith(b'PASS ') for line in result.stdout.splitlines())
    if result.returncode or passed != len(commands):
        sys.exit(f'FAIL: нативный сценарий Android, этап {passed + 1}/{len(commands)}')
    print('PASS: Android отправил тот же вопрос, показал тот же ответ, два шага и открыл RAG-источник')


if __name__ == '__main__':
    main()
