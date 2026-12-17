#!/usr/bin/env python3
"""Day 32: independent checks against a disposable loopback installation."""
import argparse
import json
import os
import re
import sys
import time
from collections import Counter
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
from uuid import uuid4


HERE = Path(__file__).resolve().parent


def require(ok, label):
    if not ok:
        raise ValueError(label)


def records(file):
    with (HERE / file).open(encoding='utf-8') as stream:
        return [json.loads(line) for line in stream]


def permits(note, filters):
    return (not note.get('privateNote')
            and note.get('archived', False) == filters.get('archived', False)
            and ('category' not in filters or note['category'] == filters['category'])
            and ('favorite' not in filters or note.get('favorite', False) == filters['favorite'])
            and (not filters.get('tags') or bool(set(note['tags']) & set(filters['tags']))))


def corpus():
    notes, questions = records('notes.jsonl'), records('questions.jsonl')
    by_ref = {n['ref']: n for n in notes}
    require(list(by_ref) == [f'N{i:02}' for i in range(1, 51)] and len(notes) == 50, '50 уникальных заметок')
    require([q['ref'] for q in questions] == [f'Q{i:02}' for i in range(1, 21)], '20 уникальных вопросов')
    require(Counter(n['owner'] for n in notes) == {'a': 40, 'b': 10}, 'распределение владельцев')
    require(sum(bool(n.get('privateNote')) for n in notes) == 5, 'пять приватных заметок')
    for q in questions:
        require(bool(q['sources']) != bool(q.get('refuse')), q['ref'] + ': sources xor refuse')
        require(bool(q.get('facts')) == bool(q['sources']), q['ref'] + ': факты для ответа')
        for ref in q['sources']:
            note = by_ref[ref]
            require(note['owner'] == q['owner'] and permits(note, q.get('filters', {})), q['ref'] + ': источник')
    return notes, questions


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class Api:
    def __init__(self, origin):
        url = urlsplit(origin)
        require(url.scheme in ('http', 'https') and url.hostname in ('localhost', '127.0.0.1', '::1')
                and not (url.username or url.password or url.path.rstrip('/') or url.query or url.fragment),
                'используйте только локальный origin без пути')
        self.base = origin.rstrip('/') + '/api/v1'
        self.open = build_opener(ProxyHandler({}), NoRedirect()).open

    def call(self, method, path, *, token=None, key=None, body=None, status=200, sse=False, android=False):
        headers = {'Accept': 'text/event-stream' if sse else 'application/json'}
        if token:
            headers['Authorization'] = f'Bearer {token}'
        if key:
            headers['Idempotency-Key'] = key
        if android:
            headers['X-Client'] = 'android'
        if body is not None:
            headers['Content-Type'] = 'application/json'
        req = Request(self.base + path, method=method, headers=headers,
                      data=json.dumps(body, ensure_ascii=False).encode() if body is not None else None)
        try:
            response = self.open(req, timeout=60)
        except HTTPError as err:
            response = err
        with response:
            expected = status if isinstance(status, tuple) else (status,)
            require(response.code in expected, f'{method} {path}: HTTP {response.code}, ожидался {status}')
            if sse:
                require(response.headers.get_content_type() == 'text/event-stream', path + ': SSE Content-Type')
                return parse_sse(response, conversation=path == '/conversations/stream')
            result = json.load(response)
            if response.code != 200:
                require(isinstance(result, dict) and 'code' in result and 'message' in result,
                        f'{path}: отсутствует Problem')
            return result if response.code == 200 or not isinstance(status, tuple) else None


def parse_sse(stream, *, conversation=False):
    kinds = {'delta', 'source', 'done', 'error'}
    if conversation:
        kinds.add('step')
    kind, data, events = None, [], []
    for line in stream:
        line = line.decode().rstrip('\r\n')
        if not line:
            if data:
                event = json.loads('\n'.join(data))
                require(kind == event.get('type') and kind in kinds, 'тип SSE')
                events.append(event)
                if kind in ('done', 'error'):
                    return events
            kind, data = None, []
        elif line.startswith('event:'):
            kind = line[6:].lstrip(' ')
        elif line.startswith('data:'):
            data.append(line[5:].lstrip(' '))
    raise ValueError('SSE завершился без done/error')


def note_write(note):
    result = dict(text=note['text'], title=note['title'], tags=note['tags'], category=note['category'],
                  baseVersion=0, favorite=note.get('favorite', False), archived=note.get('archived', False),
                  privateNote=note.get('privateNote', False), tasks=[])
    if 'task' in note:
        result['tasks'].append(dict(id=str(uuid4()), text=note['task'], done=False))
    return result


def all_changes(api, token, after=0):
    changes = []
    for _ in range(300):
        page = api.call('GET', f'/sync?after={after}', token=token)
        for change in page['changes']:
            require(after < change['cursor'] <= page['cursor'], 'sync: cursor изменения вне страницы')
            require(not changes or changes[-1]['cursor'] < change['cursor'], 'sync: порядок cursor')
            require(bool(change.get('note')) != change['deleted'], 'sync: содержимое tombstone')
            changes.append(change)
        require(page['cursor'] >= after, 'sync: cursor не должен уменьшаться')
        if not page['hasMore']:
            return page['cursor'], changes
        require(page['cursor'] > after, 'sync: cursor завис на hasMore')
        after = page['cursor']
    raise ValueError('sync: более 300 страниц в учебной базе')


def account(api, invite):
    return api.call('POST', '/auth/register', android=True,
                    body=dict(email=f'qa-{uuid4().hex}@example.test', password=uuid4().hex, invite=invite))['accessToken']


def smoke(api, a, b, notes):
    note_id, key = str(uuid4()), str(uuid4())
    path = '/notes/' + note_id
    body = note_write(notes[35])  # private: не ждём модель, cursor не меняется фоновым enrichment
    cursor, _ = all_changes(api, a)
    first = api.call('PUT', path, token=a, key=key, body=body)
    require(first['status'] == 'PRIVATE' and first['text'] == body['text'], 'private write')
    require(api.call('GET', path, token=a)['id'] == note_id, 'GET собственной заметки')
    after, changes = all_changes(api, a, cursor)
    require(any(c['id'] == note_id and c['note']['text'] == body['text'] for c in changes), 'sync: пропало создание')
    for _ in range(2):
        repeated = api.call('PUT', path, token=a, key=key, body=body)
        require(repeated['version'] == first['version'], 'повтор увеличил версию')
    require(all_changes(api, a, after) == (after, []), 'повтор изменил sync')
    changed = dict(body, text='Другой синтетический текст.')
    api.call('PUT', path, token=a, key=key, body=changed, status=409)
    for p in (path, path + '/related'):
        api.call('GET', p, token=b, status=404)
    require(not any(c['id'] == note_id for c in all_changes(api, b)[1]), 'чужая заметка в sync')
    changed['baseVersion'] = first['version']
    updated = api.call('PUT', path, token=a, key=str(uuid4()), body=changed)
    require(updated['version'] == first['version'] + 1 and updated['text'] == changed['text'], 'редактирование')
    api.call('PUT', path, token=a, key=str(uuid4()), body=changed, status=409)
    tomb = api.call('DELETE', f"{path}?baseVersion={updated['version']}", token=a, key=str(uuid4()))
    require(tomb['id'] == note_id and tomb['deleted'] and not tomb.get('note')
            and tomb['version'] == updated['version'] + 1, 'DELETE: tombstone')
    api.call('GET', path, token=a, status=404)
    api.call('PUT', path, token=a, key=key, body=body, status=404)
    _, page = all_changes(api, a, after)
    require(any(c['id'] == note_id and c['deleted'] for c in page), 'sync: отсутствует tombstone')
    print('PASS: sync, PRIVATE, изоляция, повтор PUT, конфликт, tombstone')

    # Independent tasks: idempotency, owner isolation and survival after note deletion.
    source_id = str(uuid4())
    source = api.call('PUT', '/notes/' + source_id, token=a, key=str(uuid4()), body=note_write(notes[35]))
    task_id, task_key = str(uuid4()), str(uuid4())
    task = dict(baseVersion=0, title='Учебная независимая задача', description='Проверка задач',
                dueDate='2028-02-29', priority='HIGH', done=False, noteId=source_id)
    created_task = api.call('PUT', '/tasks/' + task_id, token=a, key=task_key, body=task)
    require(created_task['version'] == 1 and created_task['noteId'] == source_id, 'создание задачи')
    repeated_task = api.call('PUT', '/tasks/' + task_id, token=a, key=task_key, body=task)
    require(repeated_task['version'] == 1, 'повтор PUT задачи увеличил версию')
    api.call('PUT', '/tasks/' + task_id, token=b, key=str(uuid4()),
             body=dict(task, noteId=None), status=404)
    require(not any(t['id'] == task_id for t in api.call('GET', '/tasks', token=b)), 'чужая задача в списке')
    api.call('DELETE', f'/notes/{source_id}?baseVersion={source["version"]}', token=a, key=str(uuid4()))
    tasks = api.call('GET', '/tasks', token=a)
    surviving = next((t for t in tasks if t['id'] == task_id), None)
    require(surviving is not None and surviving['version'] == 2 and not surviving.get('noteId')
            and surviving['title'] == task['title'], 'задача не пережила удаление заметки')
    deleted_task = api.call('DELETE', f'/tasks/{task_id}?baseVersion=2', token=a, key=str(uuid4()))
    require(deleted_task['status'] == 'DELETED' and deleted_task['version'] == '3', 'DELETE задачи')
    require(not any(t['id'] == task_id for t in api.call('GET', '/tasks', token=a)), 'удалённая задача в списке')
    print('PASS: задачи — CRUD, идемпотентность, изоляция, сохранение после удаления заметки')


def wait_notes(api, tokens, docs, expected, timeout):
    waiting = dict(docs)
    versions = {}
    deadline = time.monotonic() + timeout
    while waiting:
        for ref, (uid, n) in list(waiting.items()):
            current = api.call('GET', '/notes/' + uid, token=tokens[n['owner']])
            status = current['status']
            goal = 'PRIVATE' if n.get('privateNote') else expected
            require(current['text'] == n['text'], f'{ref}: потерялся оригинал')
            if status == goal:
                versions[ref] = current['version']
                del waiting[ref]
            else:
                require(status in ('PENDING', 'PROCESSING'), f'{ref}: {status}, ожидался {goal}')
        if waiting:
            require(time.monotonic() < deadline, 'истекло ожидание обработки: ' + ', '.join(waiting))
            time.sleep(2)
    return versions


def normalized(text):
    return re.sub(r'\s+', ' ', text.casefold().replace('ё', 'е')).strip()


def rag(api, tokens, notes, questions, timeout):
    docs = {}
    for n in notes:
        uid = str(uuid4())
        api.call('PUT', '/notes/' + uid, token=tokens[n['owner']], key=str(uuid4()), body=note_write(n))
        docs[n['ref']] = (uid, n)
    versions = wait_notes(api, tokens, docs, 'READY', timeout)
    note_by_id = {uid: (ref, n) for ref, (uid, n) in docs.items()}
    first_thread = None
    for q in questions + [questions[0]]:  # независимый новый threadId для второго Q01
        thread = str(uuid4())
        label = q['ref']
        token = tokens[q['owner']]
        payload = dict(threadId=thread, question=q['question'], **({'filters': q['filters']} if 'filters' in q else {}))
        events = api.call('POST', '/chat', token=token, body=payload, sse=True)
        require(events[-1]['type'] == 'done', f'{label}: неуспешный SSE')
        answer = normalized(''.join(e['text'] for e in events if e['type'] == 'delta'))
        sources = set()
        for citation in (e['citation'] for e in events if e['type'] == 'source'):
            require(citation['id'] in note_by_id, f'{label}: неизвестный источник')
            ref, note = note_by_id[citation['id']]
            require(note['owner'] == q['owner'] and permits(note, q.get('filters', {})), f'{label}: недопустимый источник')
            require(citation['quote'].strip() and citation['quote'] in note['text']
                    and citation['version'] == versions[ref], f'{label}: недословная/устаревшая цитата')
            sources.add(ref)
        require(not any(normalized(s) in answer for s in q.get('forbidden', [])), f'{label}: запрещённый факт')
        if q.get('refuse'):
            require(not sources and re.search(r'недостаточ|не (?:наш|могу|удалос|указан|говор|содерж|извест)|нет |отсутств', answer),
                    f'{label}: требуется явный отказ без источников')
        else:
            require(set(q['sources']) <= sources, f'{label}: не все ожидаемые источники')
            require(all(normalized(fact) in answer for fact in q['facts']), f'{label}: отсутствует ожидаемый факт')
        if first_thread is None:
            first_thread = thread
            history = api.call('GET', '/chat/' + thread, token=token)
            require([m['role'] for m in history] == ['user', 'assistant'], 'порядок истории')
            other = api.call('GET', '/chat/' + thread, token=tokens['b'], status=(200, 404))
            require(other in (None, []), 'история другого владельца')
        print(f'PASS: {label} (новый поток)')
    uid = docs['N01'][0]
    api.call('DELETE', f"/notes/{uid}?baseVersion={versions['N01']}", token=tokens['a'], key=str(uuid4()))
    hits = api.call('POST', '/search', token=tokens['a'], body={'query': questions[0]['question']})
    require(all(h['id'] != uid for h in hits), 'удалённый источник остался в поиске')
    history = api.call('GET', '/chat/' + first_thread, token=tokens['a'], status=(200, 404))
    require(history in (None, []), 'диалог с удалённым источником остался доступен')
    print('PASS: удалённые заметка, индекс и связанный диалог')


def failure(api, token, timeout):
    body = dict(text='Учебная карточка ошибки AI.', title='Учебная ошибка', category='qa',
                tags=[], baseVersion=0, favorite=False, archived=False, privateNote=False, tasks=[])
    uid = str(uuid4())
    path = '/notes/' + uid
    saved = api.call('PUT', path, token=token, key=str(uuid4()), body=body)
    doc = {'FAIL': (uid, dict(owner='a', text=body['text']))}
    versions = wait_notes(api, {'a': token}, doc, 'FAILED', timeout)
    require(versions['FAIL'] == saved['version'], 'ошибка AI изменила версию')
    cursor, changes = all_changes(api, token)
    require(any(c['id'] == uid and c.get('note', {}).get('status') == 'FAILED' for c in changes), 'FAILED отсутствует в sync')
    key = str(uuid4())
    retry_path = f"{path}/retry?baseVersion={saved['version']}"
    api.call('POST', retry_path, token=token, key=key)
    api.call('POST', retry_path, token=token, key=key)
    versions = wait_notes(api, {'a': token}, doc, 'FAILED', timeout)
    require(versions['FAIL'] == saved['version'], 'retry AI изменил версию')
    require(all_changes(api, token, cursor)[0] > cursor, 'retry AI не изменил cursor')
    print('PASS: ошибка AI и retry не уничтожают исходник')


def egress(api, token, notes, timeout, probe_port):
    probe = build_opener(ProxyHandler({}), NoRedirect())

    def stats():
        with probe.open(f'http://127.0.0.1:{probe_port}/stats', timeout=5) as response:
            return json.load(response)

    before = stats()
    require(before['private_hits'] == 0, 'запустите новый probe без предыдущих прогонов')
    private = notes[35]
    public = dict(notes[0], text='Учебный позитивный контроль PUBQA-TEXT-01.')
    docs = {}
    for n in (private, public):
        uid = str(uuid4())
        api.call('PUT', '/notes/' + uid, token=token, key=str(uuid4()), body=note_write(n))
        docs[n['ref']] = (uid, n)
    wait_notes(api, {'a': token}, docs, 'READY', timeout)
    uid = docs[private['ref']][0]
    require(any(c['id'] == uid for c in all_changes(api, token)[1]), 'приватная заметка отсутствует в sync')
    query = 'Что нарисовано в центре личной карточки проекта Спираль?'
    hits = api.call('POST', '/search', token=token, body={'query': query})
    require(all(hit['id'] != uid for hit in hits), 'приватная заметка в RAG-поиске')
    events = api.call('POST', '/chat', token=token, sse=True, body=dict(threadId=str(uuid4()), question=query))
    require(events[-1]['type'] == 'done' and all(
        e['type'] != 'source' or e['citation']['id'] != uid for e in events), 'приватный источник или ошибка chat')
    after = stats()
    require(after['public_hits'] > before['public_hits'], 'probe не получил публичный маркер: контроль не сработал')
    require(after['private_hits'] == 0, 'приватный маркер отправлен провайдеру')
    print('PASS: sync приватной заметки, исключение из RAG, нулевой private egress при положительном контроле')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['validate', 'smoke', 'rag', 'failure', 'egress'])
    parser.add_argument('--probe-port', type=int, default=19032)
    parser.add_argument('--origin', default='http://127.0.0.1:8032')
    parser.add_argument('--timeout', type=int, default=240)
    args = parser.parse_args()
    notes, questions = corpus()
    if args.mode == 'validate':
        print('PASS: 50 заметок и 20 контрольных вопросов')
        return
    invite = os.environ.get('BRAIN_QA_INVITE')
    require(invite, 'задайте BRAIN_QA_INVITE только для одноразовой локальной базы')
    api = Api(args.origin)
    require(api.call('GET', '/health').get('status') == 'UP', 'сервер не готов')
    a = account(api, invite)
    if args.mode == 'failure':
        failure(api, a, args.timeout)
    elif args.mode == 'egress':
        egress(api, a, notes, args.timeout, args.probe_port)
    else:
        b = account(api, invite)
        if args.mode == 'smoke':
            smoke(api, a, b, notes)
        else:
            rag(api, {'a': a, 'b': b}, notes, questions, args.timeout)


if __name__ == '__main__':
    try:
        main()
    except (ValueError, KeyError, TypeError, URLError, OSError) as exc:
        # Не печатать тела ответов/запросов, токены и пароль приглашения.
        text = str(exc) if type(exc) is ValueError else type(exc).__name__
        sys.exit(f'FAIL: {text}')
