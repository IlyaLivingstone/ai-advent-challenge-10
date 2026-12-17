"""Run only inside monitoring-mocks in the disposable Day 33 Compose project."""
import base64
import json
import os
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from decimal import Decimal as D
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, build_opener, ProxyHandler
from uuid import uuid4

from acceptance import Api, NoRedirect, require
from agent_acceptance import seed, verify, conversation
from monitoring_mock import QUESTION, ANSWER

OPEN = build_opener(ProxyHandler({}), NoRedirect()).open
BASE = 'http://api:8080/internal/monitoring/v1'
PUBLIC = 'http://caddy'
CONTROL = 'http://127.0.0.1:8080'
PROM = 'http://prometheus:9090'
TZ = timezone.utc
TOKEN = os.environ.get('BRAIN_QA_MONITOR_TOKEN', '')
INVITE = os.environ.get('BRAIN_QA_INVITE', '')


def now():
    return datetime.now(TZ)


def call(url, *, code=200, token=None, basic=None, body=None, raw=False):
    headers = {'Authorization': 'Bearer ' + token} if token else {}
    if basic:
        headers['Authorization'] = 'Basic ' + base64.b64encode(basic).decode()
    headers.update({'Content-Type': 'application/json'} if body is not None else {})
    request = Request(url, data=json.dumps(body).encode() if body is not None else None, headers=headers)
    try:
        response = OPEN(request, timeout=7)
    except HTTPError as exc:
        response = exc
    with response:
        require(response.code == code, f'HTTP {response.code}, ожидался {code} ({request.get_method()} {request.host})')
        content = response.read()
        return (content if raw else (json.loads(content, parse_float=D) if content else None)), response.headers


def wait(label, condition, timeout=50):
    cut = time.monotonic() + timeout
    while time.monotonic() < cut:
        try:
            value = condition()
            if value:
                return value
        except (URLError, TimeoutError, ValueError):
            pass
        time.sleep(0.35)
    raise ValueError(f'не дождались: {label}')


def api():
    client = Api('http://127.0.0.1')  # network location is not supplied by user input
    client.base = PUBLIC + '/api/v1'
    return client


def status():
    return call(CONTROL + '/_status')[0]


def get(start, end=None, resource='summary', **params):
    q = urlencode(dict(**{'from': start.isoformat(), 'to': (end or now()).isoformat()}, **params))
    return call(f'{BASE}/{resource}?{q}', token=TOKEN)[0]


def prom(expr):
    value = call(PROM + '/api/v1/query?' + urlencode(dict(query=expr)))[0]
    return [D(entry['value'][1]) for entry in value['data']['result']]


def message(prefix, start=0, *, timeout=25):
    def received():
        return next((m for m in status()['delivered'][start:] if m.startswith(prefix)), None)
    got = wait(prefix, received, timeout)
    print('TG:', got, flush=True)
    return got


def question(text, prefix):
    count = len(status()['delivered'])
    call(CONTROL + '/_update', body={'text': text})
    return message(prefix, count)


def capture(stage):
    # Observer windows end on a whole second; avoid racing the exclusive upper bound.
    time.sleep(1.05)
    got = question('Что происходит?', '🔍 Second Brain')
    match = re.search(r'🕐 ([\d.]+) ([\d:]+)–(?:([\d.]+) )?([\d:]+) UTC', got)
    require(match, 'у оперативного ответа нет точного окна UTC')
    day, first, last_day, last = match.groups()
    begin, end = [datetime.strptime(f'{d} {t} +0000', '%d.%m.%Y %H:%M:%S %z')
                  for d, t in [(day, first), (last_day or day, last)]]
    require(end - begin == timedelta(seconds=35), 'окно ответа не совпадает с окном алерта')
    db = get(begin, end)
    require(f"Попытки LLM: {db['attempts']} · ошибки: {db['errors']} · отмены: {db['cancelled']}" in got and
            all(f'{key}: {value}' in got for key, value in db['errors_by_type'].items()),
            'попытки и типы ошибок ответа не совпали с БД за указанное окно')
    finished = db['successes'] + db['errors']
    require(f"Доля ошибок без отмен: {D(db['errors']) * 100 / finished:.2f}% ({db['errors']}/{finished})" in got and
            D(re.search(r'p95: ([0-9.]+) мс', got).group(1)) == db['duration_ms']['p95'],
            'доля ошибок и p95 ответа не совпали с БД за указанное окно')
    print(f"СВЕРКА {stage}: {db['attempts']} попыток, {db['errors']} ошибок, {db['cost_usd']:.6f} USD, p95 {db['duration_ms']['p95']} мс", flush=True)
    return db


def check_security(normal_token):
    q = urlencode({'from': (now() - timedelta(hours=1)).isoformat(), 'to': now().isoformat()})
    url = BASE + '/summary?' + q
    for token in (None, 'wrong-synthetic', normal_token):
        _, h = call(url, code=401, token=token)
        require(h.get('Cache-Control') == 'no-store', '401 может кэшироваться')
    _, h = call(url, token=TOKEN, body={}, code=405, raw=True)
    require(h.get('Allow') == 'GET', 'read-only: нет Allow GET')
    call(BASE + '/summary?from=invalid&to=invalid', code=400, token=TOKEN)
    for path in ('/internal/monitoring/v1/summary', '/%69nternal/monitoring/v1/top', '/actuator/prometheus', '/metrics'):
        call(PUBLIC + path, code=404, token=TOKEN, raw=True)
    call(PUBLIC + '/', raw=True)
    call('http://grafana:3000/api/dashboards/uid/day33-second-brain', code=401)
    print('PASS: Caddy 404 закрытых путей, API 401/400/405, Grafana 401 без входа; Web HTTP 200')


def incident():
    brain = api()
    token = brain.call('POST', '/auth/register', android=True, body=dict(
        email=f'qa-{uuid4().hex}@example.test', password=uuid4().hex, invite=INVITE))['accessToken']
    check_security(token)
    wait('Prometheus up=1', lambda: prom('up{job="second-brain"}') == [1])
    grafana_auth = b'admin:' + os.environ['BRAIN_QA_GRAFANA_PASSWORD'].encode()
    dashboard = call('http://grafana:3000/api/dashboards/uid/day33-second-brain', basic=grafana_auth)[0]['dashboard']
    proxy = call('http://grafana:3000/api/datasources/proxy/uid/day33-prometheus/api/v1/query?' +
                 urlencode(dict(query='up{job="second-brain"}')), basic=grafana_auth)[0]
    require(len(dashboard['panels']) == 10 and [p['value'][1] for p in proxy['data']['result']] == ['1'],
            'Grafana: дашборд или соединение datasource')
    print('PASS: Grafana поставила 10 панелей и проксирует живой Prometheus (up=1)')
    daily = message('Ежедневная сводка Second Brain')
    today = now().date()
    require(f'{today - timedelta(days=1)} 00:00:00+00:00; {today} 00:00:00+00:00' in daily and
            'Попытки: 0' in daily and 'нет данных' in daily, 'ежедневная сводка проверяет не те сутки')
    for flags in ({'foreign': True}, {'group': True}):
        total = len(status()['delivered'])
        ident = call(CONTROL + '/_update', body=dict(text='/summary', **flags))[0]['id']
        wait('неавторизованный update потреблён', lambda: status()['offset'] > ident)
        require(len(status()['delivered']) == total, 'ответ отправлен для недоверенного update')
    print('PASS: Telegram reporter: приватный владелец, отчёт за прошлые сутки без выдуманной статистики')

    def traffic(calls):
        call(CONTROL + '/_schedule', body={'calls': calls})
        for code, _, _, _ in calls:
            thread = str(uuid4())
            events = brain.call('POST', '/conversations/stream', token=token, sse=True,
                                body=dict(threadId=thread, question=QUESTION, readOnly=True))
            if code == 200:
                require(events[-1]['type'] == 'done' and events[-1]['reply']['text'] == ANSWER and
                        brain.call('GET', '/conversations/' + thread, token=token)[0]['reply']['text'] == ANSWER,
                        'регрессия SSE или сохранения истории чата')
            else:
                require(events[-1]['type'] == 'error' or events[-1]['reply']['status'] == 'ERROR',
                        'чат принял отказ провайдера за успех')
        require(status()['scheduled'] == 0, 'неиспользованные ответы мока')

    start = now()
    traffic([(200, 0, 1, False), (200, 0, 2, True), (200, 0, 3, False), (200, 0, 5, True)])
    baseline = wait('4 baseline attempts', lambda: (d if (d := get(start))['attempts'] == 4 else None))
    require((baseline['input_tokens'], baseline['output_tokens'], baseline['cache_hit_tokens'], baseline['cache_miss_tokens'],
             baseline['cost_usd'], baseline['cost_known_attempts'], baseline['turns']) == (20, 11, 12, 8, D('0.000080'), 4, 4),
            'неверный учёт SSE/JSON usage или десятичного тарифа')
    message('ПРЕДУПРЕЖДЕНИЕ: дневной бюджет LLM')
    require(capture('до сбоя')['errors'] == 0, 'baseline содержит ошибки')

    outage = now()
    traffic([(429, 0.95, 0, False), (503, 1.15, 0, False), (429, 0.97, 0, False), (503, 1.20, 0, False)])
    wait('8 attempts recorded', lambda: get(start)['attempts'] == 8)
    incident_db = capture('во время сбоя')
    errors = {'http_429': 2, 'http_5xx': 2}
    require(incident_db['errors_by_type'] == errors and incident_db['attempts'] == 8 and
            incident_db['cost_known_attempts'] == 4 and incident_db['duration_ms']['p95'] >= 700,
            'не сходятся число попыток, коды, покрытие расхода или задержка')
    alert = message('КРИТИЧНО: доля ошибок LLM')
    ratio = re.search(r'Ошибки: ([0-9]+)/([0-9]+)', alert)
    require(ratio and D(ratio[1]) / D(ratio[2]) >= D('0.15'), 'критический алерт не показывает переход порога')
    message('ПРЕДУПРЕЖДЕНИЕ: задержка LLM p95')
    # The API is allowed to omit null-valued measures.
    require(get(outage).get('cost_usd') is None, 'ошибки без usage превратились в измеренный ноль')
    attempts = get(start, resource='top', by='cost', group='attempt', limit=5)['items']
    turns = get(start, resource='top', by='cost', group='turn', limit=5)['items']
    durations = get(start, resource='top', by='duration', group='attempt', limit=4)['items']
    expected = [D(n) / D(1_000_000) for n in (29, 21, 17, 13)]
    require([r['cost_usd'] for r in attempts] == [r['cost_usd'] for r in turns] == expected and
            all(r['attempts'] == r['cost_known_attempts'] == 1 for r in turns), 'неверный стоимостный топ')
    millis = [r['duration_ms'] for r in durations]
    require(millis == sorted(millis, reverse=True) and all(r['status'] == 'error' for r in durations),
            'медленный топ не отражает инъекции задержки')
    cost_top = question('/top cost turn 4 сегодня', 'Период [')
    require(all(f'{r["turn_id"]} · {cost:.6f} USD' in cost_top for r, cost in zip(turns, expected)), 'Telegram top не совпал с API')
    print('PASS: топ стоимости 4. 0.000013 · 3. 0.000017 · 2. 0.000021 · 1. 0.000029 USD; неизвестные исключены')
    require(status()['codes'] == {'200': 4, '429': 2, '503': 2}, 'счётчики провайдера неожиданно отличаются')
    for kind in errors:
        name = f'sum(second_brain_llm_attempts_total{{job="second-brain",error_type="{kind}"}})'
        wait(f'Prometheus {kind}=2', lambda: prom(name) == [2])
    require(prom('up{job="second-brain"}') == [1], '429/503 провайдера ошибочно сломали скрейп')
    print('PROMETHEUS: http_429=2, http_5xx=2; up=1 (провайдер и API различаются)')

    wait('ошибки вышли из окна алерта', lambda: get(now() - timedelta(seconds=35))['errors'] == 0, timeout=42)
    require(not any(m.startswith('ВОССТАНОВЛЕНИЕ: доля ошибок LLM') for m in status()['delivered']),
            'пустое окно объявлено восстановлением')
    traffic([(200, 0, 5, False), (200, 0, 1, True)])
    wait('10 attempts recorded', lambda: get(start)['attempts'] == 10)
    require(capture('после восстановления')['errors'] == 0, 'ошибки остались в оперативной сводке')
    message('ВОССТАНОВЛЕНИЕ: доля ошибок LLM')
    message('ВОССТАНОВЛЕНИЕ: задержка LLM p95')
    require('122.00%' in message('КРИТИЧНО: дневной бюджет LLM') or
            any('109.00%' in x for x in status()['delivered'] if x.startswith('КРИТИЧНО: дневной бюджет LLM')),
            'бюджет не перешёл из warn в crit по измеренной сумме')
    full = get(start)
    require((full['cost_usd'], full['cost_known_attempts'], full['attempts'], full['errors_by_type']) ==
            (D('0.000122'), 6, 10, errors), 'не совпал итог всего инцидента')
    print('PASS: после восстановления окна история сохранилась — 10 попыток, 4 ошибки, 0.000122 USD (6/10).')


def outage_check():
    initial = len(status()['delivered'])
    message('КРИТИЧНО: доступность API', initial, timeout=55)
    message('КРИТИЧНО: доступность скрейпа', initial, timeout=60)
    require('Источник данных мониторинга недоступен. Типы ошибок, доля ошибок и p95: нет данных.' in
            question('Что происходит?', '🔍 Second Brain'),
            'при падении API вопрос вернул числа или неверную причину')


def restart_check():
    delivery = status()['delivered']
    for signal in ('доступность API', 'доступность скрейпа'):
        after = max(i for i, x in enumerate(delivery) if x.startswith(f'КРИТИЧНО: {signal}')) + 1
        message(f'ВОССТАНОВЛЕНИЕ: {signal}', after, timeout=55)
    current = status()
    require(current['offset'] > 0 and sum(x.startswith('Ежедневная сводка') for x in current['delivered']) == 1 and
            sum(x.startswith('КРИТИЧНО: дневной бюджет LLM') for x in current['delivered']) == 1 and
            sum('Источник данных мониторинга недоступен. Типы ошибок' in x for x in current['delivered']) == 1,
            'рестарт сбросил offset или дедупликацию')
    day = now().replace(hour=0, minute=0, second=0, microsecond=0)
    total = get(day)
    require((total['attempts'], total['cost_usd']) == (10, D('0.000122')), 'данные потеряны после рестарта API')
    client = api()
    token, data = seed(client, INVITE)
    verify(client, token, data)
    conversation(client, token, data)
    wait('фактические исполнения инструментов', lambda: get(day)['tools'].get('search_notes', {}).get('success', 0) > 0)
    print('PASS: после восстановления API и Observer, суточная сводка и алерт не повторились; SQL сохранил расход и ошибки')


if __name__ == '__main__':
    try:
        require(TOKEN and INVITE, 'изолированные синтетические настройки обязательны')
        {'incident': incident, 'outage': outage_check, 'restart': restart_check}[sys.argv[1]]()
    except (ValueError, OSError) as exc:
        sys.exit(f'FAIL: {exc if type(exc) is ValueError else type(exc).__name__}')
