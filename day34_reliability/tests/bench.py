"""Tiny E2E profile. Run via bench.sh in the disposable Compose mock container."""
import json
import sys
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from decimal import Decimal
from statistics import median
from threading import Barrier
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
from uuid import uuid4

from reliability_mock import COLOR_ANSWER, CONTEXT, FOLLOWUPS, NORMAL_ANSWER, encode

API = 'http://caddy/api/v1'
CTRL = 'http://127.0.0.1:8080'
MONITOR = 'http://api:8080/internal/monitoring/v1/summary'
METRICS = 'http://api:8080/actuator/prometheus'
TARIFF = dict(version='synthetic-day34-v1', input_hit=1, input_miss=3, output=4)
SIMPLE_TARIFF = dict(version='synthetic-simple-v1', input_hit='0.25', input_miss=1, output=2)
RAG_QUERY = 'Когда запуск пилота Маяк?'
NOTE = 'Маяк: учебный запуск пилота назначен на 24 декабря. В пилоте участвуют 12 человек.'
BURST_DELAY = 0.45
TIMEOUT_DELAY = 10.6  # Day 33 agent attempt deadline is 10 seconds, not configurable.


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def req(url, *, method=None, token=None, key=None, body=None, sse=False, raw=False):
    media_type = 'text/event-stream' if sse else 'text/plain' if raw else 'application/json'
    headers = {'Accept': media_type, 'X-Client': 'android'}
    if token:
        headers['Authorization'] = f'Bearer {token}'
    if key:
        headers['Idempotency-Key'] = key
    if body is not None:
        headers['Content-Type'] = 'application/json'
    request = Request(url, method=method, headers=headers, data=encode(body) if body is not None else None)
    try:
        response = build_opener(ProxyHandler({}), NoRedirect()).open(request, timeout=16)
    except HTTPError as e:
        response = e
    with response:
        data = response.read().decode()
        if raw:
            return response.status, data, response.headers
        if response.headers.get_content_type() == 'text/event-stream':
            events = []
            for block in data.replace('\r\n', '\n').split('\n\n'):
                lines = [line[5:].strip() for line in block.splitlines() if line.startswith('data:')]
                if lines:
                    events.append(json.loads('\n'.join(lines)))
            return response.status, events, response.headers
        return response.status, json.loads(data) if data else None, response.headers


def require(condition, detail):
    if not condition:
        raise ValueError(detail)


def get(url, **kwargs):
    code, data, _ = req(url, **kwargs)
    require(code == 200, f'unexpected HTTP {code} at {url}')
    return data


def account():
    return get(API + '/auth/register', body=dict(email=f'qa-{uuid4().hex}@example.test',
        password=uuid4().hex, invite='synthetic-day34-invite'))['accessToken']


def seed_note(token, private=False, require_ready=True):
    ident = str(uuid4())
    path = API + f'/notes/{ident}'
    get(path, method='PUT', token=token, key=str(uuid4()), body=dict(baseVersion=0,
        title='Маяк учебный пилот', text=NOTE, tags=[], category='qa',
        favorite=False, archived=False, privateNote=private, tasks=[]))
    if not private:
        cut = time.monotonic() + 16
        while time.monotonic() < cut:
            note = get(path, token=token)
            hits = get(API + '/search', token=token, body=dict(query='маяк', limit=4))
            if any(hit['id'] == ident for hit in hits) and (not require_ready or note['status'] == 'READY'):
                break
            time.sleep(0.1)
        else:
            raise ValueError('synthetic note not indexed')
    return path


def logical(question, token, *, thread=None, path='/conversations/stream', gate=None):
    body = dict(threadId=thread or str(uuid4()), question=question)
    if path == '/conversations/stream':
        body['readOnly'] = True
    if gate:
        gate.wait(5)
    started = time.monotonic()
    status, data, headers = req(API + path, token=token, body=body, sse=True)
    elapsed = round((time.monotonic() - started) * 1000, 3)
    if isinstance(data, list):
        terminals = [e for e in data if e['type'] in ('done', 'error')]
        require(len(terminals) == 1 and terminals[0] == data[-1], 'expected exactly one final SSE done/error')
        last = terminals[0]
        reply = last.get('reply') or {}
        answer = reply.get('text') or ''.join(e.get('text') or '' for e in data if e['type'] == 'delta')
        result = dict(terminal=last['type'], code=last.get('code'), reply_status=reply.get('status'),
                      retry_after=last.get('retryAfterSeconds'), answer=answer,
                      message=last.get('text') if last['type'] == 'error' else None,
                      sources=sum(e['type'] == 'source' for e in data), deltas=sum(e['type'] == 'delta' for e in data))
    else:
        result = dict(terminal=None, code=(data or {}).get('code'), message=(data or {}).get('message'),
                      retry_after=headers.get('Retry-After'))
    result['ok'] = (status == 200 and result['terminal'] == 'done' and result['reply_status'] != 'ERROR'
                    and bool(result['sources'] if path == '/chat' else result['reply_status'] == 'ANSWER'))
    result.update(http=status, ms=elapsed, path=path, question=question, _token=token, _thread=body['threadId'])
    return result


def now():
    return datetime.now(timezone.utc).isoformat()


def mock_idle():
    cut = time.monotonic() + 12
    while time.monotonic() < cut:
        status = get(CTRL + '/_status')
        if not status['active']:
            return status
        time.sleep(0.05)
    raise ValueError('provider did not return to idle')


def summarize_provider(calls):
    known = [r['usage'] for r in calls if r['usage'] is not None]
    total = Decimal(0)
    for row in calls:
        u = row['usage']
        if u is None:
            continue
        tariff = SIMPLE_TARIFF if row['model'] == 'deepseek-flash' else TARIFF
        total += (u['prompt_cache_hit_tokens'] * Decimal(tariff['input_hit'])
                  + u['prompt_cache_miss_tokens'] * Decimal(tariff['input_miss'])
                  + u['completion_tokens'] * Decimal(tariff['output']))
    return dict(attempts=len(calls), usage_samples_known=len(known), usage_samples_unknown=len(calls) - len(known),
                known_subtotal_usd=str(Decimal(total).scaleb(-6)) if known else None,
                total_usd=str(Decimal(total).scaleb(-6)) if len(known) == len(calls) else None,
                known_prompt_tokens=sum(u['prompt_tokens'] for u in known) if known else None,
                known_completion_tokens=sum(u['completion_tokens'] for u in known) if known else None,
                provider_outcomes=dict(Counter(str(row['outcome']) for row in calls)))


def cache_metrics():
    data = get(METRICS, token='synthetic-day34-monitor', raw=True)
    values = {}
    for line in data.splitlines():
        if line.startswith('second_brain_llm_cache_requests_total{'):
            label, sample = line.rsplit(' ', 1)
            for kind in ('hit', 'miss'):
                if f'result="{kind}"' in label:
                    values[kind] = int(Decimal(sample))
    return values


def history_audit(results):
    seen = {}
    for r in results:
        token, thread = r.pop('_token'), r.pop('_thread')
        key = (thread, token)
        if key not in seen:
            endpoint = '/chat/' if r['path'] == '/chat' else '/conversations/'
            turns = get(API + endpoint + thread, token=token)
            seen[key] = (turns, [])
        seen[key][1].append(r)
    extra, mismatch = 0, 0
    for turns, logical_results in seen.values():
        successful = [r for r in logical_results if r['ok']]
        if logical_results[0]['path'] == '/chat':
            answers = [m['text'] for m in turns if m['role'] == 'assistant']
            questions = [m['text'] for m in turns if m['role'] == 'user']
        else:
            answers = [m['reply']['text'] for m in turns]
            questions = [m['question'] for m in turns]
        extra += max(0, len(answers) - len(successful))
        mismatch += (answers != [r['answer'] for r in successful] or questions != [r['question'] for r in successful])
    return dict(threads=len(seen), extra_turns=extra, mismatched_threads=mismatch)


def measure(name, fn, *, parallel=1, users=1, schedule=(), audit=False):
    mock_idle()
    get(CTRL + '/_schedule', body=dict(calls=schedule))
    initial_cache = cache_metrics() if audit else {}
    start = now()
    begin = time.monotonic()
    results = fn()
    wall = round((time.monotonic() - begin) * 1000, 3)
    end = now()
    status = mock_idle()
    monitoring = get(MONITOR + '?' + urlencode({'from': start, 'to': end}), token='synthetic-day34-monitor')
    final_cache = cache_metrics() if audit else {}
    history = history_audit(results) if audit else None
    if not audit:
        for r in results:
            del r['_token'], r['_thread']
    calls = status['calls']
    latency = [r['ms'] for r in results]
    return dict(name=name, from_utc=start, to_utc=end, results=results, parallel=parallel,
                users=users, schedule=schedule, wall_ms=wall, successful=sum(r['ok'] for r in results),
                errors=sum(not r['ok'] for r in results), median_ms=round(median(latency), 3), max_ms=max(latency),
                provider_peak_in_flight=status['peak_active'], provider=summarize_provider(calls),
                provider_calls=calls, monitor_summary=monitoring, history=history,
                cache_delta={kind: count - initial_cache[kind] for kind, count in final_cache.items()})


def standard(audit):
    rag = account()
    seed_note(rag)
    yield measure('repeat_rag', lambda: [logical(RAG_QUERY, rag, path='/chat') for _ in range(5)], audit=audit)
    unique = account()
    thread = str(uuid4())
    yield measure('unique_context', lambda: [logical(q, unique, thread=thread if i < 3 else None)
        for i, q in enumerate((CONTEXT, *FOLLOWUPS, 'Ответь на учебный запрос №4.', 'Сколько открытых учебных задач?'))],
        audit=audit)
    users = [account() for _ in range(5)]

    def burst():
        gate = Barrier(5)
        with ThreadPoolExecutor(max_workers=5) as pool:
            work = [pool.submit(logical, f'Всплеск: учебный запрос №{i+1}.', user, gate=gate)
                    for i, user in enumerate(users)]
            return [future.result() for future in work]

    yield measure('burst_distinct_users', burst, parallel=5, users=5, schedule=[(200, BURST_DELAY)] * 5, audit=audit)
    if not audit:
        yield from faults(audit=False)


def faults(audit):
    for name, response in (('provider_429', 429), ('provider_503', 503), ('provider_timeout', 'drop')):
        owner = account()
        yield measure(name, lambda: [logical(f'Сбой: {name}.', owner)],
                      schedule=([(response, TIMEOUT_DELAY)] * 2 if response == 'drop' else [(response, 0)]), audit=audit)
    if audit:
        owner = account()
        yield measure('provider_503_exhausted', lambda: [logical('Сбой: provider_503_exhausted.', owner)],
                      schedule=[(503, 0)] * 2, audit=True)


def run(mode, audit):
    if mode == 'standard':
        yield from standard(audit)
        return
    if mode == 'faults':
        yield from faults(audit)
        return
    owner = account()
    if mode == 'rate':
        yield measure('single_user_limit', lambda: [logical(f'Лимит: учебный запрос №{i+1}.', owner) for i in range(4)], audit=audit)
    elif mode == 'disabled':
        path = seed_note(owner, private=True)
        yield measure('model_disabled', lambda: [logical('Облако отключено: учебный запрос.', owner)], audit=audit)
        yield dict(name='disabled_non_llm_read', note_preserved=get(path, token=owner)['text'] == NOTE,
                   search_status=req(API + '/search', token=owner, body=dict(query='маяк'))[0])
        if audit:
            rag = account()
            seed_note(rag, require_ready=False)
            yield measure('model_disabled_rag_cold', lambda: [logical(RAG_QUERY, rag, path='/chat')], audit=True)
    elif mode == 'budget':
        yield measure('budget_guard', lambda: [logical('Слишком малый бюджет: учебный запрос.', owner)], audit=audit)
    elif mode == 'recovery':
        yield measure('model_restored', lambda: [logical('Облако восстановлено: учебный запрос.', owner)], audit=audit)
    else:
        raise ValueError('invalid phase')


if __name__ == '__main__':
    variant, mode = sys.argv[1:]
    health = get(API + '/health')
    expected = {'before': 'day33-frozen', 'after': 'day34-local'}[variant]
    require(health['version'] == expected, f'wrong version: {health}')
    print(json.dumps(dict(name='phase', phase=mode, variant=variant, health=health, tariff=TARIFF,
                          simple_tariff=SIMPLE_TARIFF if variant == 'after' else None),
                     ensure_ascii=False), flush=True)
    for scenario in run(mode, variant == 'after'):
        print(json.dumps(scenario, ensure_ascii=False), flush=True)
