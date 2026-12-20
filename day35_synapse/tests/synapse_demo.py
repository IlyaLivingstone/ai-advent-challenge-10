#!/usr/bin/env python3
"""Seed a fresh synthetic account via the real loopback API and optionally verify RAG."""
import argparse
import json
import time
from collections import Counter
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
from uuid import uuid4

BASE = 'http://127.0.0.1:18535/api/v1'
QUESTION = 'Что известно про Synapse?'
NOTES = [
    ('Synapse · карта знаний', 'Карта',
     'Synapse — интерактивная карта знаний Second Brain. Карта показывает заметки и фрагменты: заметка собирает свои фрагменты, '
     'а семантическая связь определяется близостью эмбеддингов текста. На карте можно вращать сцену, приблизить источник и открыть '
     'заметку. Расстояние между точками на экране само по себе не измеряет сходство.'),
    ('Узлы, рёбра и навигация', 'Карта',
     'Карта знаний Synapse отображает заметку как узел и связывает её с проиндексированными фрагментами текста. Для тематически близких '
     'заметок появляются семантические рёбра по косинусной близости эмбеддингов. Камера вращается жестом, выбранный узел можно приблизить '
     'и открыть исходную заметку в библиотеке.'),
    ('От вопроса до источника', 'Поиск',
     'Поиск Synapse возвращает фрагменты актуальных заметок. Стадия «Найдено» показывает сырую выдачу, стадия «В контексте» — фрагменты, '
     'действительно переданные генератору. Цитата указывает на конкретный фрагмент, связанный с версией заметки и номером в индексе.'),
    ('Происхождение цитаты', 'Поиск',
     'В Synapse происхождение ответа прозрачно: вопрос запускает поиск, найденный фрагмент может попасть в контекст, затем из источника '
     'показывается дословная цитата. Точное соответствие определяется идентификатором заметки, её версией и порядковым номером фрагмента.'),
    ('Обслуживание дождемера', 'Полевой журнал',
     'На метеоплощадке проверяют воронку осадкомера, уровень подставки и чистоту измерительного цилиндра. После дождя количество воды '
     'записывают в журнал с датой замера и высотой столба осадков. Такие наблюдения помогают оценить сезонные изменения на участке.'),
    ('Ручная проверка индекса', 'Поиск',
     'Первый обход помогает понять, достаточно ли хорошо разделён длинный текст. Старый результат может ссылаться на прежнюю версию, '
     'а у отредактированного материала уже собственная нумерация фрагментов. Лабораторная проверка создаёт заметку обычным API, '
     'дожидается ответа фонового обработчика и сравнивает адреса фрагментов в разных потоках. Прямая запись в базу в этой проверке не используется. '
     'Строки документа читают последовательно и оставляют границу там, где завершается слово. При обратном переходе на первоисточник '
     'веб-приложение открывает актуальную заметку в библиотеке. Обработчик индексирует каждую часть отдельно и между соседними порциями '
     'остаётся небольшой общий участок текста. Так ключевое предложение легче найти даже тогда, когда оно рядом с границей.\n\n'
     'Synapse подсвечивает фрагмент по точному номеру. Из выдачи выбирается только подтверждённая часть текста, которая ушла генератору. '
     'В карточке цитаты сохраняется дословный текст, а не пересказ ответа.'),
]


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


OPENER = build_opener(ProxyHandler({}), NoRedirect())


def request(path, method='GET', payload=None, token=None, extra=None, timeout=20):
    headers = {'Accept': 'application/json', **(extra or {})}
    body = None if payload is None else json.dumps(payload).encode('utf-8')
    if body is not None:
        headers['Content-Type'] = 'application/json'
    if token:
        headers['Authorization'] = f'Bearer {token}'
    return OPENER.open(Request(BASE + path, data=body, method=method, headers=headers), timeout=timeout)


def api(*args, **kwargs):
    with request(*args, **kwargs) as response:
        return json.load(response)


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def event_stream(token):
    with request('/conversations/stream', 'POST', {
        'threadId': str(uuid4()), 'question': QUESTION, 'readOnly': True, 'timeZone': 'UTC',
    }, token, {'Accept': 'text/event-stream', 'X-Synapse-Trace': '1'}, timeout=90) as response:
        lines = []
        for line in response:
            line = line.rstrip(b'\r\n')
            if line.startswith(b'data:'):
                lines.append(line[5:].lstrip(b' '))
            elif not line and lines:
                yield json.loads(b'\n'.join(lines))
                lines.clear()


def key(ref):
    return ref['noteId'], ref['version'], ref['ordinal']


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--expect-semantic', action='store_true', help='Require >=1 real BGE-M3 edge.')
    parser.add_argument('--seed-only', action='store_true', help='Do not ask the demo question through the API yet.')
    args = parser.parse_args()
    version = api('/version')
    check(version.get('version') == 'day35-local', 'Not the Day 35 loopback sandbox; refused to seed.')
    email = f'synapse-{uuid4().hex[:12]}@example.test'
    password = 'day35-disposable-demo'
    token = api('/auth/register', 'POST', {'email': email, 'password': password, 'invite': 'synthetic-day35-invite'},
                extra={'X-Client': 'web'})['accessToken']
    ids = set()
    passages = {}
    for title, category, text in NOTES:
        note_id = str(uuid4())
        ids.add(note_id)
        passages[note_id] = text
        api(f'/notes/{note_id}', 'PUT', {
            'baseVersion': 0, 'title': title, 'text': text, 'category': category, 'tags': [], 'tasks': [],
            'privateNote': False, 'archived': False, 'favorite': False,
        }, token, {'Idempotency-Key': str(uuid4())})

    started = time.monotonic()
    while True:
        graph = api('/synapse/map', token=token, timeout=10)
        counts = Counter(link['kind'] for link in graph['links'])
        if {note['noteId'] for note in graph['notes']} == ids and (not args.expect_semantic or counts['semantic'] > 0):
            break
        check(time.monotonic() - started < 150,
              f'Index did not reach expected map: {len(graph["notes"])}/{len(ids)} notes, {counts["semantic"]} semantic edges')
        time.sleep(1)

    chunks = {key(ref) for ref in graph['chunks']}
    check(counts['contains'] == len(chunks) and len(chunks) > len(ids) and not graph['truncated'], 'Unexpected map shape for this seed')
    result = {'email': email, 'password': password, 'url': 'http://127.0.0.1:18535/', 'question': QUESTION,
              'notes': len(ids), 'chunks': len(chunks), 'contains': counts['contains'], 'semantic': counts['semantic']}
    if not args.seed_only:
        events = list(event_stream(token))
        stages = [event.get('stage', event.get('type')) for event in events]
        check(stages and stages[-1] == 'done' and 'error' not in stages, f'Incomplete RAG stream: {stages}')
        retrieved = {key(ref) for event in events if event.get('stage') == 'retrieve' for ref in event['chunks']}
        context = {key(ref) for event in events if event.get('stage') == 'context' for ref in event['chunks']}
        exact = [event for event in events if event['type'] == 'source' and event.get('chunk')]
        check(retrieved and context and exact and context <= retrieved <= chunks,
              f'RAG references are not actual chunks of this map: {stages}')
        check(stages.index('retrieve') < stages.index('context') < events.index(exact[0]), f'Wrong live RAG stage order: {stages}')
        check(any(any(step.get('tool') == 'search_notes' and step.get('success') for step in event['reply']['steps'])
                  for event in events if event['type'] == 'done'), 'The real search_notes tool was not called')
        for event in exact:
            ref, citation = key(event['chunk']), event['citation']
            check(ref in context and (citation['id'], citation['version']) == ref[:2] and citation['quote'] in passages[ref[0]],
                  'A citation is not tied to a real context fragment')
        result['rag'] = {'retrieved': len(retrieved), 'context': len(context), 'exactSources': len(exact)}
        result['sources'] = [{'chunk': event['chunk'], 'citation': event['citation']} for event in exact]
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    try:
        main()
    except HTTPError as error:
        raise SystemExit(f'Sandbox HTTP error {error.code} for {error.url}') from None
