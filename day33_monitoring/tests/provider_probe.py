#!/usr/bin/env python3
"""Loopback-only DeepSeek test double; records counts, never request bodies."""
import argparse
import json
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Lock

from agent_fixture import SLOW, agent_response


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, status, value):
        data = json.dumps(value).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path != '/stats':
            return self.reply(404, {})
        with self.server.lock:
            stats = dict(self.server.counts)
        self.reply(200, stats)

    def agent_stream(self, payload, answer, bump):
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()
        def chunk(delta, finish=None):
            event = dict(choices=[dict(index=0, delta=delta, finish_reason=finish)])
            self.wfile.write(b'data: ' + json.dumps(event).encode() + b'\n\n')
            self.wfile.flush()
        try:
            bump('agent_sse')
            if answer.get('tool_calls'):
                chunk(dict(tool_calls=[dict(index=i, **call) for i, call in enumerate(answer['tool_calls'])]))
                chunk({}, 'tool_calls')
            else:
                content = answer['content']
                # Withhold the second paragraph to exercise partial delivery and client disconnects.
                boundary = content.find('", "', content.find('[')) if '[' in content else -1
                if boundary > 0:
                    chunk(dict(content=content[:boundary+2]))
                    question = next(m['content'] for m in reversed(payload['messages']) if m['role'] == 'user')
                    time.sleep(8 if question == SLOW else 0.35)
                    content = content[boundary+2:]
                chunk(dict(content=content))
                chunk({}, 'stop')
            self.wfile.write(b'data: [DONE]\n\n')
        except (BrokenPipeError, ConnectionResetError):
            bump('agent_disconnect')

    def do_POST(self):
        try:
            # Spring RestClient streams the request with HTTP/1.1 chunked encoding.
            if self.headers.get('Transfer-Encoding', '').lower() == 'chunked':
                raw = bytearray()
                while True:
                    length = int(self.rfile.readline(128).split(b';', 1)[0], 16)
                    if not 0 <= length <= 4_000_000 - len(raw):
                        raise ValueError()
                    raw.extend(self.rfile.read(length))
                    if self.rfile.read(2) != b'\r\n':
                        raise ValueError()
                    if not length:
                        break
            else:
                length = int(self.headers.get('Content-Length', '0'))
                if not 0 < length <= 4_000_000:
                    raise ValueError()
                raw = self.rfile.read(length)
            payload = json.loads(raw)
        except (ValueError, UnicodeError):
            return self.reply(400, {'error': {'message': 'Invalid synthetic request'}})
        body = json.dumps(payload, ensure_ascii=False).casefold()
        with self.server.lock:
            self.server.counts['requests'] += 1
            self.server.counts['private_hits'] += int('privqa-' in body)
            self.server.counts['public_hits'] += int('pubqa-' in body)
        if not self.path.endswith('/chat/completions'):
            return self.reply(404, {'error': {'message': 'Unexpected synthetic endpoint'}})
        if self.server.fail:
            return self.reply(400, {'error': {'message': 'Injected synthetic provider failure', 'type': 'invalid_request_error'}})
        def bump(key):
            with self.server.lock:
                self.server.counts[key] = self.server.counts.get(key, 0) + 1
        agent = payload['messages'][0]['content'].startswith('Ты — агент заметок и задач')
        if agent and not self.server.agent_fixture:
            return self.reply(400, {'error': {'message': 'Agent fixture disabled'}})
        if payload.get('stream') and not agent:
            bump('rag_sse')
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream')
            self.end_headers()
            segments = []
            if self.server.quote_first:
                # Transport-only demo: echo the first retrieved passage, no relevance judgement.
                sources = json.loads(payload['messages'][-1]['content'])['sources']
                if sources:
                    segments.append(dict(source=sources[0]['source'], quote=sources[0]['passage'][:600]))
            chunk = dict(id='qa', object='chat.completion.chunk', created=0, model='deepseek-chat',
                         choices=[dict(index=0, delta=dict(role='assistant', content=json.dumps(dict(segments=segments), ensure_ascii=False)), finish_reason=None)])
            self.wfile.write(b'data: ' + json.dumps(chunk).encode() + b'\n\n')
            chunk['choices'] = [dict(index=0, delta={}, finish_reason='stop')]
            self.wfile.write(b'data: ' + json.dumps(chunk).encode() + b'\n\ndata: [DONE]\n\n')
            return
        answer = None
        if self.server.agent_fixture:
            try:
                answer = agent_response(payload, bump)
            except (AssertionError, KeyError, TypeError, ValueError, StopIteration, IndexError):
                bump('bad_agent_request')
                return self.reply(400, {'error': {'message': 'Unexpected synthetic agent request'}})
        if answer is None:
            answer = dict(content=json.dumps(dict(title='Учебная карточка', summary='Учебная проверка', tags=[],
                                                  category='qa', tasks=[]), ensure_ascii=False))
        if agent and payload.get('stream'):
            return self.agent_stream(payload, answer, bump)
        finish = 'tool_calls' if answer.get('tool_calls') else 'stop'
        self.reply(200, dict(id='qa', object='chat.completion', created=0, model='deepseek-chat',
                             choices=[dict(index=0, message=dict(role='assistant', **answer), finish_reason=finish)],
                             usage=dict(prompt_tokens=5, completion_tokens=5, total_tokens=10)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=19033)
    parser.add_argument('--fail', action='store_true')
    parser.add_argument('--quote-first', action='store_true', help='Echo top passage for SSE tests, NOT an AI model')
    parser.add_argument('--agent-fixture', action='store_true', help='Enable day-32 tool scenarios and --quote-first')
    args = parser.parse_args()
    with ThreadingHTTPServer(('127.0.0.1', args.port), Handler) as server:
        server.fail = args.fail
        server.quote_first = args.quote_first or args.agent_fixture
        server.agent_fixture = args.agent_fixture
        server.lock = Lock()
        server.counts = dict(requests=0, private_hits=0, public_hits=0)
        print(f'QA provider probe: http://127.0.0.1:{server.server_port}', flush=True)
        server.serve_forever()


if __name__ == '__main__':
    main()
