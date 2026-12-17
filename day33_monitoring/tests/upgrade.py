#!/usr/bin/env python3
"""Exercise two local executable jars on a fresh disposable PostgreSQL database."""
import os
import secrets
import subprocess
import sys
import time
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4
from zipfile import ZipFile
from urllib.error import URLError

from acceptance import Api, account, all_changes, note_write

api = Api('http://127.0.0.1:18033')
invite = secrets.token_hex(18)


@contextmanager
def running(jar, name):
    env = dict(PATH=os.environ['PATH'], SERVER_PORT='18033', SERVER_ADDRESS='127.0.0.1',
               BRAIN_INVITE=invite, BRAIN_VERSION=name,
               SPRING_DATASOURCE_URL='jdbc:postgresql://127.0.0.1:55333/day33_monitoring',
               SPRING_DATASOURCE_USERNAME='brain', SPRING_DATASOURCE_PASSWORD=os.environ['POSTGRES_PASSWORD'])
    with subprocess.Popen(['java', '-Xmx320m', '-jar', jar], env=env, stdout=subprocess.DEVNULL) as process:
        try:
            for _ in range(120):
                if process.poll() is not None:
                    raise RuntimeError(f'{name} failed to start')
                try:
                    if api.call('GET', '/version')['version'] == name:
                        break
                except URLError:
                    time.sleep(.5)
            else:
                raise TimeoutError(name)
            yield
        finally:
            process.terminate()
            process.wait(20)


def main(old, new):
    for jar, v4 in [(old, False), (new, True)]:
        with ZipFile(jar) as archive:
            assert any(n.endswith('/V4__agent_proposals.sql') for n in archive.namelist()) == v4
    note, task = str(uuid4()), str(uuid4())
    data = note_write(dict(text='Private upgrade fixture', title='Upgrade', category='QA', tags=['qa'], privateNote=True))
    with running(old, 'baseline'):
        token = account(api, invite)
        api.call('PUT', '/notes/'+note, token=token, body=data, key=str(uuid4()))
        api.call('PUT', '/tasks/'+task, token=token, key=str(uuid4()),
                 body=dict(title='Old task', baseVersion=0, priority='HIGH', done=False, noteId=note))
        print('PASS: baseline created account, note and linked task', flush=True)
    for version, jar, name in [(1, new, 'upgrade'), (2, old, 'rollback'), (3, new, 're-upgrade')]:
        with running(jar, name):
            record, = api.call('GET', '/tasks', token=token)
            assert record['id'] == task and record['version'] == version and record['noteId'] == note
            assert record['done'] == (version % 2 == 0)
            changes = all_changes(api, token)[1]
            current = changes[-1]['note']
            assert current['id'] == note and current['version'] == version and current['text'] == data['text']
            data.update(baseVersion=version, text=name)
            api.call('PUT', '/notes/'+note, token=token, body=data, key=str(uuid4()))
            api.call('PUT', '/tasks/'+task, token=token, key=str(uuid4()),
                     body=dict(title='Old task', baseVersion=version, priority='HIGH', done=not record['done'], noteId=note))
            print('PASS:', name, 'existing session, sync and task read/write', flush=True)


if __name__ == '__main__':
    main(Path(sys.argv[1]), Path('backend/build/libs/second-brain.jar'))
