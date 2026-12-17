"""Deterministic wire responses for the synthetic day-32 agent checks only."""
import json

NOTE = 'Маяк: выпуск мобильного клиента'
NOTE_TEXT = 'Маяк — учебный выпуск мобильного клиента. Пилотная группа: 12 участников.'
COUNT = 'Сколько открытых задач связано с заметкой «Маяк»?'
MOVE = 'Перенеси срок задачи «Проверить сборку» на 24 декабря 2028 года.'
SECOND = 'Вторую'
CREATE = 'Создай задачу «Проверить резервное копирование».'
FAIL = 'Учебный отказ инструмента: посчитай открытые задачи.'
NEW_TASK = 'Проверить резервное копирование'
NEW_DATE = '2028-12-24'
SEARCH = 'Что известно о пилоте Маяка?'
SLOW = 'Подробно расскажи о пилоте Маяка.'
LINK = 'Создай по этой заметке задачу проверить пилот.'


def result(status, text):
    return dict(content=json.dumps(dict(status=status, text=text), ensure_ascii=False))


def tool(n, name, **args):
    return dict(content=None, tool_calls=[dict(id=f'qa-{n}', type='function',
                function=dict(name=name, arguments=json.dumps(args, ensure_ascii=False)))])


def agent_response(payload, bump):
    messages = payload['messages']
    system = messages[0]['content']
    question = [m['content'] for m in messages if m['role'] == 'user'][-1]
    active = bool(payload.get('tools'))
    if system.startswith('Классифицируй только прямую текущую просьбу пользователя'):
        assert not active and len(messages) == 2
        envelope = json.loads(question)
        if envelope['currentUserMessage'] == SECOND and envelope['recentUserMessages'] == [MOVE]:
            intent = 'UPDATE_TASK'
        elif envelope['currentUserMessage'] in (CREATE, LINK) and not envelope['recentUserMessages']:
            intent = 'CREATE_TASK'
        else:
            intent = 'NONE'
        bump('intent_' + intent)
        return dict(content=json.dumps(dict(intent=intent)))
    if 'search_notes — для сведений' not in system:
        return None  # Standard note enrichment, handled by the probe itself.
    output = [m for m in messages if m['role'] == 'tool']
    data = None
    if output:
        last = output[-1]
        assert last['tool_call_id'] == f'qa-{len(output)}'
        data = json.loads(last['content'])
        if not data['ok']:
            assert question == FAIL and not active and data['error']
            bump('failed_tool_returned')
            return result('ANSWER', 'ЛОЖНЫЙ ОТВЕТ: открытых задач — 999.')
        if data.get('pending') is True:
            assert question in (SECOND, CREATE, LINK) and not active
            bump('pending_returned')
            return result('PROPOSAL', 'Предложение готово; изменения ещё не применены.')
    assert active
    if question in (SEARCH, SLOW):
        if data is None:
            return tool(1, 'search_notes', query='Маяк учебный выпуск мобильного клиента пилотная группа')
        if not any('12 участников' in note['quote'] for note in data['notes']):
            return result('ANSWER', 'В открытых заметках нет сведений о пилоте.')
        return dict(content=json.dumps(dict(status='ANSWER', parts=[
            'Маяк — учебный выпуск мобильного клиента.', 'В пилотной группе 12 участников.'
        ]), ensure_ascii=False))
    if question in (CREATE, LINK) and not any(t['function']['name'] == 'create_task' for t in payload['tools']):
        return result('ANSWER', 'Включён режим только чтения. Задачи не изменены.')
    if question == LINK:
        previous = [json.loads(m['content']) for m in messages if m['role'] == 'assistant']
        notes = [c for m in reversed(previous) for c in m.get('candidates', []) if c['kind'] == 'note']
        if not notes:
            return result('CLARIFY', 'По какой заметке создать задачу?')
        return tool(1, 'create_task', title='Проверить пилот', noteId=notes[0]['id'])
    if question == COUNT:
        if data is None:
            return tool(1, 'search_notes', query='Маяк учебный выпуск мобильного клиента пилотная группа')
        if len(output) == 1:
            note = next(n for n in data['notes'] if 'Маяк' in n['quote'] and '12 участников' in n['quote'])
            bump('rag_note_returned')
            return tool(2, 'count_tasks', noteId=note['id'], done=False)
        bump('count_returned')
        return result('ANSWER', f"Открытых задач по заметке «Маяк»: {data['count']}.")
    if question == MOVE:
        if data is None:
            return tool(1, 'list_tasks', query='Проверить сборку', done=False)
        assert data['count'] == 2
        tasks = data['tasks']
        return result('CLARIFY', f"Какую задачу перенести? 1. {tasks[0]['title']}. 2. {tasks[1]['title']}.")
    if question == SECOND:
        entry = json.loads(messages[-2]['content'])
        assert entry['status'] == 'CLARIFY' and messages[-3]['content'] == MOVE
        ids = [c['id'] for c in entry['candidates'] if c['kind'] == 'task']
        assert len(ids) == 2
        return tool(1, 'update_task', taskId=ids[1], dueDate=NEW_DATE)
    if question == CREATE:
        return tool(1, 'create_task', title=NEW_TASK)
    if question == FAIL:
        return tool(1, 'count_tasks', done='не boolean')  # Real server-side validation failure.
    raise ValueError('unknown synthetic agent scenario')
