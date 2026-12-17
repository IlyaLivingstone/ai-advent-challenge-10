#!/usr/bin/env python3
"""Check real day-32 local API, DB, RAG and DeepSeek wire using a synthetic provider."""
import argparse
import json
import os
import sys
from pathlib import Path
from uuid import uuid4

from acceptance import Api, note_write, require, wait_notes
from agent_fixture import COUNT, CREATE, FAIL, LINK, MOVE, NEW_DATE, NEW_TASK, NOTE, NOTE_TEXT, SEARCH, SECOND


def seed(api, invite):
    email = f'qa-agent-{uuid4().hex}@example.test'
    password = uuid4().hex
    token = api.call('POST', '/auth/register', android=True,
                     body=dict(email=email, password=password, invite=invite))['accessToken']

    def note(title, text, private=False):
        uid = str(uuid4())
        data = dict(owner='a', title=title, text=text, tags=[], category='qa', privateNote=private)
        api.call('PUT', '/notes/' + uid, token=token, key=str(uuid4()), body=note_write(data))
        return uid, data

    def task(title, due='2028-12-20', done=False, note_id=None):
        return api.call('PUT', '/tasks/' + str(uuid4()), token=token, key=str(uuid4()),
                        body=dict(baseVersion=0, title=title, noteId=note_id, dueDate=due, done=done,
                                  description='Учебная задача', priority='NORMAL'))

    source, public = note(NOTE, NOTE_TEXT)
    internal, private = note('Маяк (приватная)', 'Маяк — PRIVQA-AGENT-01, не отправлять.', private=True)
    web = task('Проверить сборку Web', note_id=source)
    android = task('Проверить сборку Android', note_id=source)
    task('Провести пилот', done=True, note_id=source)
    task('Исправить опечатку', note_id=None)
    task('Приватная задача', note_id=internal)
    docs = {'NOTE': (source, public), 'PRIVATE': (internal, private)}
    versions = wait_notes(api, {'a': token}, docs, 'READY', 90)
    return token, dict(email=email, password=password, question=COUNT, expected='Открытых задач по заметке «Маяк»: 2.',
                       failureQuestion=FAIL, noteId=source, version=versions['NOTE'], web=web['id'], android=android['id'])


def verify(api, token, seed_data):
    def snapshot():
        return {t['id']: t for t in api.call('GET', '/tasks', token=token)}

    def turn(question, thread=None):
        thread = thread or str(uuid4())
        reply = api.call('POST', '/agent/turn', token=token,
                         body=dict(threadId=thread, question=question, timeZone='Europe/Moscow'))
        require(reply['threadId'] == thread, 'неверный threadId в ответе')
        return reply

    def decision(reply, value):
        return api.call('POST', '/agent/decision', token=token, body=dict(
            threadId=reply['threadId'], proposalId=reply['proposal']['id'], decision=value))

    def steps(reply):
        return [(s['tool'], s['success']) for s in reply['steps']]

    before = snapshot()
    require(len(before) == 5, 'не все контроли подсчёта посеяны')
    reply = turn(COUNT)
    require(reply['status'] == 'ANSWER' and reply['text'] == seed_data['expected'], 'неверный подсчёт')
    require(steps(reply) == [('search_notes', True), ('count_tasks', True)] and not reply.get('proposal'), 'порядок шагов')
    citations = reply['citations']
    require(len(citations) == 1 and citations[0]['id'] == seed_data['noteId'] and
            citations[0]['version'] == seed_data['version'] and citations[0]['quote'].strip() and
            citations[0]['quote'] in NOTE_TEXT, 'неверная/приватная RAG-цитата')
    require(snapshot() == before, 'подсчёт изменил задачи')
    print('PASS: поиск заметки → count_tasks по ID → 2 открытые; дословная RAG-цитата')

    clarify = turn(MOVE)
    require(clarify['status'] == 'CLARIFY' and steps(clarify) == [('list_tasks', True)] and
            '1. Проверить сборку Android' in clarify['text'] and '2. Проверить сборку Web' in clarify['text'] and
            not clarify.get('proposal') and snapshot() == before, 'уточнение должно перечислить две задачи без записи')
    pending = turn(SECOND, clarify['threadId'])
    require(pending['status'] == 'PROPOSAL' and steps(pending) == [('update_task', True)], 'нет предложения после уточнения')
    draft = pending['proposal']
    second = seed_data['web']
    require(draft['taskId'] == second and draft['before'] == before[second] and
            draft['after']['dueDate'] == NEW_DATE and snapshot() == before, 'предложение или данные до подтверждения')
    applied = decision(pending, 'CONFIRM')
    require(applied['status'] == 'CONFIRMED' and applied['task']['id'] == second, 'подтверждение переноса')
    expected = dict(before[second], version=before[second]['version']+1, dueDate=NEW_DATE,
                    updatedAt=applied['task']['updatedAt'])
    after = {**before, second: expected}
    require(snapshot() == after and applied['task'] == expected, 'запись затронула другую задачу или поле')
    require(decision(pending, 'CONFIRM')['task'] == expected and snapshot() == after, 'повтор подтвердил задачу дважды')
    print('PASS: неоднозначность → «Вторую» в том же threadId → перенос только после CONFIRM, повтор не пишет')

    pending_new = turn(CREATE)
    require(pending_new['status'] == 'PROPOSAL' and steps(pending_new) == [('create_task', True)] and
            pending_new['proposal']['after']['title'] == NEW_TASK and snapshot() == after, 'создание до решения')
    require(decision(pending_new, 'CANCEL')['status'] == 'CANCELLED' and snapshot() == after, 'отмена изменила задачи')
    print('PASS: подготовка новой задачи и отмена без записи')

    failed = turn(FAIL)
    require(failed['status'] == 'ERROR' and steps(failed) == [('count_tasks', False)] and
            not any(failed.get(k) for k in ('proposal', 'task', 'citations')) and
            '999' not in failed['text'] and snapshot() == after, 'ошибка инструмента выдала ложный ответ/запись')
    print('PASS: управляемый сбой count_tasks; ложный ответ провайдера отброшен, записи нет')


def conversation(api, token, seed_data):
    thread = str(uuid4())
    def ask(question, read_only=False):
        return api.call('POST', '/conversations/stream', token=token, sse=True,
                        body=dict(threadId=thread, question=question, readOnly=read_only))

    def history():
        return api.call('GET', '/conversations/' + thread, token=token)

    events = ask(SEARCH)
    require([e['type'] for e in events] == ['step', 'source', 'delta', 'delta', 'done'], 'поток поиска')
    require(events[1]['citation']['id'] == seed_data['noteId'] and
            events[2]['text'] + events[3]['text'] == events[-1]['reply']['text'], 'источник и абзацы')
    require(history()[0]['reply'] == events[-1]['reply'], 'потерян ответ в истории')
    draft = ask(LINK)[-1]['reply']['proposal']
    require(draft['after']['noteId'] == seed_data['noteId'], 'ссылка на заметку из истории')
    response = ask(CREATE, True)[-1]['reply']
    require(response['status'] == 'ANSWER' and not response.get('proposal') and history()[-1]['readOnly'], 'только чтение')
    api.call('POST', '/agent/decision', token=token, status=409,
             body=dict(threadId=thread, proposalId=draft['id'], decision='CONFIRM'))
    print('PASS: абзацы SSE, источник → предложение по контексту → только чтение, старое подтверждение отклонено')

    thread = str(uuid4())
    legacy = api.call('POST', '/chat', token=token, sse=True, body=dict(threadId=thread, question=SEARCH))
    require(legacy[-1]['type'] == 'done' and any(e['type'] == 'source' for e in legacy), 'старый RAG')
    require(history()[0]['reply']['citations'][0]['id'] == seed_data['noteId'], 'история старого RAG')
    require(ask(LINK)[-1]['reply']['proposal']['after']['noteId'] == seed_data['noteId'], 'контекст старого RAG')
    print('PASS: /chat SSE и продолжение старого диалога в едином чате')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--origin', default='http://127.0.0.1:8033')
    parser.add_argument('--ui-fixture', action='store_true', help='Save disposable login only to ignored .gradle-local')
    args = parser.parse_args()
    api = Api(args.origin)
    invite = os.environ.get('BRAIN_QA_INVITE')
    require(invite, 'задайте BRAIN_QA_INVITE только для локального стенда')
    require(api.call('GET', '/health').get('status') == 'UP', 'API не готов')
    token, data = seed(api, invite)
    verify(api, token, data)
    conversation(api, token, data)
    if args.ui_fixture:
        _, ui_data = seed(api, invite)
        path = Path(__file__).resolve().parents[1] / '.gradle-local/agent-qa-ui.json'
        def private_open(file, flags):
            return os.open(file, flags | os.O_NOFOLLOW, 0o600)
        with open(path, 'w', encoding='utf-8', opener=private_open) as out:
            os.fchmod(out.fileno(), 0o600)
            json.dump(ui_data, out, ensure_ascii=False)
        print('PASS: отдельный синтетический аккаунт для Web + Android; пароль не выводится')


if __name__ == '__main__':
    try:
        main()
    except (ValueError, KeyError, TypeError, OSError) as exc:
        sys.exit(f'FAIL: {exc if type(exc) is ValueError else type(exc).__name__}')
