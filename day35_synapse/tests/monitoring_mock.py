"""Day 33 only: HTTP doubles; no history of provider requests or credentials."""
import io
import json
import time
from collections import Counter, deque
from http.server import ThreadingHTTPServer
from threading import Lock

from agent_fixture import agent_response, result
from provider_probe import Handler as Provider

OWNER = 33001
BOT = '/bot123456:SYNTHETIC-day33-test/'
QUESTION = 'Мониторинг — учебный чат'
ANSWER = 'Учебный чат работает.'


class Handler(Provider):
    def do_GET(self):
        if self.client_address[0] != '127.0.0.1' or self.path != '/_status':
            return self.reply(404, {})
        with self.server.lock:
            self.reply(200, dict(codes=dict(self.server.codes), delivered=list(self.server.delivered),
                                 offset=self.server.offset, scheduled=len(self.server.schedule)))

    def payload(self):
        if self.headers.get('Transfer-Encoding', '').lower() == 'chunked':
            data = bytearray()
            while True:
                size = int(self.rfile.readline(128).split(b';', 1)[0], 16)
                if size == 0:
                    return json.loads(data)
                if not 0 < size <= 4_000_000 - len(data):
                    raise ValueError('bad chunk')
                data.extend(self.rfile.read(size))
                if self.rfile.read(2) != b'\r\n':
                    raise ValueError('bad delimiter')
        size = int(self.headers.get('Content-Length', '0'))
        if not 0 < size <= 4_000_000:
            raise ValueError('bad body size')
        return json.load(io.BytesIO(self.rfile.read(size)))

    def do_POST(self):
        try:
            data = self.payload()
            if self.path.startswith('/_') and self.client_address[0] == '127.0.0.1':
                return self.control(data)
            if self.path.startswith(BOT):
                return self.telegram(data)
            if self.path == '/chat/completions':
                return self.completions(data)
            self.reply(404, {})
        except (ValueError, KeyError, TypeError, IndexError, AssertionError, StopIteration):
            self.reply(400, {'error': {'message': 'Invalid synthetic fixture request'}})
        except (BrokenPipeError, ConnectionResetError):
            return

    def control(self, data):
        with self.server.lock:
            if self.path == '/_schedule':
                assert not self.server.schedule
                for code, delay, output, buffered in data['calls']:
                    assert code in (200, 429, 503) and 0 <= delay <= 2 and 0 <= output <= 15
                    self.server.schedule.append((code, delay, output, buffered))
                return self.reply(200, {})
            if self.path == '/_update':
                self.server.uid += 1
                self.server.updates.append(dict(update_id=self.server.uid, message=dict(
                    text=data['text'], chat={'id': OWNER if not data.get('group') else -OWNER,
                                             'type': 'group' if data.get('group') else 'private'},
                    **{'from': {'id': OWNER + int(data.get('foreign', False))}})))
                return self.reply(200, {'id': self.server.uid})
        return self.reply(404, {})

    def telegram(self, data):
        with self.server.lock:
            if self.path == BOT + 'getUpdates':
                self.server.offset = data['offset']
                values = [u for u in self.server.updates if u['update_id'] >= data['offset']]
                return self.reply(200, dict(ok=True, result=values[:data['limit']]))
            if self.path == BOT + 'sendMessage':
                assert data['chat_id'] == OWNER and isinstance(data['text'], str)
                self.server.delivered.append(data['text'])
                return self.reply(200, dict(ok=True, result={'message_id': len(self.server.delivered)}))
        return self.reply(404, {})

    def completions(self, payload):
        messages = payload['messages']
        question = next(m['content'] for m in reversed(messages) if m['role'] == 'user')
        with self.server.lock:
            if question == QUESTION:
                code, delay, out, buffered = self.server.schedule.popleft()
            else:
                code, delay, out, buffered = 200, 0, 5, False
            self.server.codes[str(code)] += 1
        if delay:
            time.sleep(delay)
        if code != 200:
            return self.reply(code, {'error': {'message': 'Injected synthetic provider status'}})
        usage = dict(prompt_tokens=5, completion_tokens=out, total_tokens=5 + out,
                     prompt_cache_hit_tokens=3, prompt_cache_miss_tokens=2)
        if question == QUESTION:
            answer = result('ANSWER', ANSWER)
        else:
            answer = agent_response(payload, lambda _: None)
            if answer is None and payload.get('stream'):
                sources = json.loads(question)['sources']
                segments = [dict(source=sources[0]['source'], quote=sources[0]['passage'][:600])] if sources else []
                answer = dict(content=json.dumps(dict(segments=segments), ensure_ascii=False))
            if answer is None:
                answer = dict(content=json.dumps(dict(title='Учебная карточка', summary='Учебная проверка',
                                                      tags=[], category='qa', tasks=[]), ensure_ascii=False))
        finish = 'tool_calls' if answer.get('tool_calls') else 'stop'
        if not payload.get('stream') or buffered:
            return self.reply(200, dict(choices=[dict(index=0, message=dict(role='assistant', **answer),
                                                     finish_reason=finish)], usage=usage))
        assert payload['stream_options']['include_usage'] is True
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        delta = (dict(tool_calls=[dict(index=i, **c) for i, c in enumerate(answer['tool_calls'])])
                 if answer.get('tool_calls') else dict(content=answer['content']))
        for event in (dict(choices=[dict(index=0, delta=delta, finish_reason=None)]),
                      dict(choices=[dict(index=0, delta={}, finish_reason=finish)]),
                      dict(choices=[], usage=usage)):
            self.wfile.write(b'data: ' + json.dumps(event).encode() + b'\n\n')
        self.wfile.write(b'data: [DONE]\n\n')


if __name__ == '__main__':
    with ThreadingHTTPServer(('0.0.0.0', 8080), Handler) as server:
        server.lock = Lock()
        server.codes = Counter()
        server.schedule = deque()
        server.updates = []
        server.delivered = []
        server.uid = server.offset = 0
        server.serve_forever()
