"""Deterministic provider for the disposable reliability/Synapse demo; never records content."""
import json
import time
from collections import deque
from http.server import ThreadingHTTPServer
from threading import Lock

from agent_fixture import agent_response, result, tool
from monitoring_mock import Handler as BufferedHandler

MODELS = {'deepseek-chat', 'deepseek-flash'}
CONTEXT = 'Запомни учебный цвет: лазурный.'
FOLLOWUPS = ('Какой цвет я назвал?', 'Повтори этот цвет одним словом.')
COLOR_ANSWER = 'Лазурный.'
NORMAL_ANSWER = 'Учебный ответ.'
SYNAPSE_QUESTION = 'Что известно про Synapse?'


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()


def fixture(payload):
    messages = payload['messages']
    system = messages[0]['content']
    question = next(m['content'] for m in reversed(messages) if m['role'] == 'user')
    if system.startswith('Режим RAG.'):
        sources = json.loads(question)['sources']
        if not sources:
            raise ValueError('missing evidence')
        first = sources[0]
        return 'rag_answer', dict(content=encode(dict(segments=[dict(
            source=first['source'], quote=first['passage'][:600])])).decode()), False
    if system.startswith('Режим ENRICH.'):
        return 'note_enrich', dict(content=encode(dict(title='Учебная карточка', summary='Учебная проверка',
            tags=[], category='qa', tasks=[], associations=[], alternativeQueries=[], contextTerms=[])).decode()), False
    if system.startswith('Классифицируй только прямую текущую просьбу пользователя'):
        return 'agent_intent', agent_response(payload, lambda _: None), False
    if not system.startswith(('Ты — агент заметок и задач', 'Агент заметок и задач.')):
        raise ValueError('unexpected prompt')
    if question == SYNAPSE_QUESTION:
        outputs = [m for m in messages if m['role'] == 'tool']
        if not outputs:
            return 'agent_chat', tool(1, 'search_notes', query='synapse'), False
        data = json.loads(outputs[-1]['content'])
        if not data['ok']:
            raise ValueError('search_notes failed')
        answer = ('Сведения о Synapse найдены в заметках. Откройте источники, чтобы прочитать фрагменты.'
                  if data['notes'] else 'В доступных заметках нет сведений о Synapse.')
        return 'agent_chat', result('ANSWER', answer), False
    if question == 'Сколько открытых учебных задач?':
        outputs = [m for m in messages if m['role'] == 'tool']
        if not outputs:
            return 'agent_chat', tool(1, 'count_tasks', done=False), False
        data = json.loads(outputs[-1]['content'])
        if not data['ok']:
            raise ValueError('count_tasks failed')
        return 'agent_chat', result('ANSWER', f"Открытых задач: {data['count']}."), False
    contextual = question in FOLLOWUPS
    if contextual and not any(m['role'] == 'user' and m['content'] == CONTEXT for m in messages[:-1]):
        raise ValueError('missing prior turn')
    return 'agent_chat', result('ANSWER', COLOR_ANSWER if contextual else NORMAL_ANSWER), contextual


class Handler(BufferedHandler):
    def do_GET(self):
        if self.client_address[0] != '127.0.0.1' or self.path != '/_status':
            return self.reply(404, {})
        with self.server.lock:
            self.reply(200, dict(active=self.server.active, peak_active=self.server.peak,
                                 calls=self.server.calls, scheduled=len(self.server.schedule)))

    def do_POST(self):
        try:
            data = self.payload()
            if self.path == '/_schedule' and self.client_address[0] == '127.0.0.1':
                return self.configure(data)
            if self.path == '/chat/completions':
                return self.complete(data)
            self.reply(404, {})
        except (BrokenPipeError, ConnectionResetError):
            return
        except (ValueError, KeyError, TypeError, IndexError, AssertionError, StopIteration):
            self.reply(400, {'error': {'message': 'Invalid synthetic fixture request'}})

    def configure(self, data):
        calls = data.get('calls', [])
        if len(calls) > 20 or any(code not in (200, 429, 503, 'drop') or not 0 <= delay <= 12
                                 for code, delay in calls):
            raise ValueError('invalid fixture schedule')
        with self.server.lock:
            if self.server.active:
                return self.reply(409, {})
            self.server.schedule = deque(calls)
            self.server.calls = []
            self.server.peak = 0
            self.server.epoch = time.monotonic()
        self.reply(200, {})

    def complete(self, payload):
        model = payload['model']
        if model not in MODELS or (payload.get('stream') and not payload['stream_options']['include_usage']):
            raise ValueError('invalid model or streaming request')
        operation, answer, context = fixture(payload)
        metered_input = {k: payload[k] for k in ('messages', 'tools') if k in payload}
        prompt = len(encode(metered_input))
        output = len(answer['content'].encode()) if answer.get('content') is not None else len(encode(answer['tool_calls']))
        with self.server.lock:
            # Bound diagnostic history, not the lifetime of the demo server.
            if len(self.server.calls) >= 64:
                self.server.calls.pop(0)
            code, delay = self.server.schedule.popleft() if self.server.schedule else (200, 0)
            self.server.active += 1
            self.server.peak = max(self.server.peak, self.server.active)
            row = dict(model=model, operation=operation, context=context, outcome=code,
                       delay_s=delay, prompt_bytes=prompt, output_bytes=None, usage=None,
                       max_tokens=payload.get('max_tokens'), start_ms=self.elapsed())
            self.server.calls.append(row)
        try:
            if delay:
                time.sleep(delay)
            if code == 'drop':
                return  # Keep headers/body silent until the API's deadline elapses.
            if code != 200:
                return self.reply(code, {'error': {'message': 'Injected synthetic provider status'}})
            first, last = (prompt + 3) // 4, (output + 3) // 4
            usage = dict(prompt_tokens=first, completion_tokens=last, total_tokens=first + last,
                         prompt_cache_hit_tokens=0, prompt_cache_miss_tokens=first)
            self.send_completion(payload, answer, usage)
            with self.server.lock:
                row.update(usage=usage, output_bytes=output)
        finally:
            with self.server.lock:
                row['end_ms'] = self.elapsed()
                self.server.active -= 1

    def elapsed(self):
        return round((time.monotonic() - self.server.epoch) * 1000, 3)

    def send_completion(self, payload, answer, usage):
        model = payload['model']
        finish = 'tool_calls' if answer.get('tool_calls') else 'stop'
        if not payload.get('stream'):
            return self.reply(200, dict(model=model, usage=usage, choices=[dict(index=0,
                message=dict(role='assistant', **answer), finish_reason=finish)]))
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        delta = (dict(tool_calls=[dict(index=i, **c) for i, c in enumerate(answer['tool_calls'])])
                 if answer.get('tool_calls') else dict(content=answer['content']))
        for event in (dict(choices=[dict(index=0, delta=delta, finish_reason=None)]),
                      dict(choices=[dict(index=0, delta={}, finish_reason=finish)]),
                      dict(choices=[], usage=usage)):
            self.wfile.write(b'data: ' + encode(dict(model=model, **event)) + b'\n\n')
        self.wfile.write(b'data: [DONE]\n\n')
        self.wfile.flush()


if __name__ == '__main__':
    with ThreadingHTTPServer(('0.0.0.0', 8080), Handler) as server:
        server.lock = Lock()
        server.calls = []
        server.active = server.peak = 0
        server.schedule = deque()
        server.epoch = time.monotonic()
        server.serve_forever()
