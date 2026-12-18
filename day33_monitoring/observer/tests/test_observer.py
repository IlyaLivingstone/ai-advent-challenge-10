from contextlib import contextmanager
from dataclasses import replace
from datetime import datetime, time, timedelta, timezone
from decimal import Decimal
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import tempfile
from threading import Thread
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit
from zoneinfo import ZoneInfo
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from clients import SourceError, Telegram
from config import Config
from main import Observer, State
from report import answer, window


NOW = datetime(2026, 12, 17, 7, tzinfo=timezone.utc)
MOCK_TOKEN = "123456:SYNTHETIC-token"
OWNER = 42


def metrics(total=8, errors=0, spend=0.005, known=None, p95=890, cancelled=0):
    known = (total if spend is not None else 0) if known is None else known
    return {"attempts": total, "turns": min(2, total), "successes": total - errors - cancelled,
            "errors": errors, "cancelled": cancelled, "retries": min(1, total),
            "input_tokens": 240 if total else None, "output_tokens": 60 if total else None,
            "cache_hit_tokens": 0 if total else None, "cache_miss_tokens": 240 if total else None,
            "usage_known_attempts": min(5, total), "cost_known_attempts": known, "cost_usd": spend,
            "duration_ms": {"p95": p95}, "errors_by_type": {"http_429": errors} if errors else {},
            "tools": {"search_notes": {"success": 4, "error": 1}} if total else {}}


def update(i, text, *, sender=OWNER, chat=OWNER, chat_type="private", **message_props):
    return {"update_id": i, "message": {"from": {"id": sender, "is_bot": False},
                                        "chat": {"id": chat, "type": chat_type}, "text": text, **message_props}}


class Fixture:
    def __init__(self):
        self.payload = metrics()
        self.health = True
        self.scrape = "1"
        self.summary_failure = False
        self.send_failure = False
        self.updates = []
        self.messages = []
        self.keyboards = []
        self.requests = []
        self.redirect = False
        self.by_window = None
        self.balances = [{'currency': 'USD', 'total_balance': '4.1035000', 'observed_at': NOW.isoformat(),
                          'from_at': '2026-12-15T21:02:10Z', 'to_at': '2026-12-16T20:59:49Z', 'delta': '-0.09013'}]

    def alter(self, method, uri, headers, body):
        url = urlsplit(uri)
        query = parse_qs(url.query)
        self.requests.append((method, url.path, query, headers.get("Authorization")))
        if method == "POST" and url.path == f"/bot{MOCK_TOKEN}/getUpdates":
            return 200, {"ok": True, "result": self.updates}
        if method == "POST" and url.path == f"/bot{MOCK_TOKEN}/sendMessage":
            assert body["chat_id"] == OWNER
            if self.send_failure:
                return 200, {"ok": False}
            self.messages.append(body["text"])
            self.keyboards.append(body['reply_markup'])
            return 200, {"ok": True, "result": {"message_id": 1}}
        if method == 'GET' and url.path == '/internal/monitoring/v1/balance':
            assert headers['Authorization'] == 'Bearer synthetic-monitor'
            if self.balances is None:
                return 503, {}
            return 200, {'from': query['from'][0], 'to': query['to'][0], 'balances': self.balances}
        if method == "GET" and url.path == "/internal/monitoring/v1/summary":
            assert headers["Authorization"] == "Bearer synthetic-monitor"
            if self.redirect:
                return 302, {}
            if self.summary_failure:
                return 503, {}
            return 200, self.by_window(query) if self.by_window else self.payload
        if method == "GET" and url.path == "/internal/monitoring/v1/top":
            assert headers["Authorization"] == "Bearer synthetic-monitor"
            item = {"request_id": "00000000-0000-0000-0000-000000000001", "cost_usd": 0.000002,
                    "duration_ms": 800, "operation": "agent_chat", "status": "success"}
            if query["group"] == ["turn"]:
                item.update(turn_id="00000000-0000-0000-0000-000000000002", attempts=3, cost_known_attempts=2)
            return 200, {"items": [item]}
        if method == "GET" and url.path == "/api/v1/health":
            return (200, {"status": "UP"}) if self.health else (503, {})
        if method == "GET" and url.path == "/api/v1/query":
            assert query == {"query": ['up{job="second-brain"}']}
            result = [] if self.scrape is None else [{"value": [0, self.scrape]}]
            return 200, {"status": "success", "data": {"resultType": "vector", "result": result}}
        raise AssertionError((method, url.path))


@contextmanager
def serve(fixture):
    class Handler(BaseHTTPRequestHandler):
        def handle_request(self):
            length = int(self.headers.get("Content-Length", 0))
            body = json.loads(self.rfile.read(length)) if length else None
            status, payload = fixture.alter(self.command, self.path, self.headers, body)
            raw = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            if status == 302:
                self.send_header("Location", "/api/v1/health")
            self.end_headers()
            self.wfile.write(raw)

        do_GET = do_POST = handle_request

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()


class ObserverIntegrationTest(unittest.TestCase):
    def setUp(self):
        self.mock = Fixture()
        root = self.enterContext(tempfile.TemporaryDirectory())
        url = self.enterContext(serve(self.mock))
        self.cfg = Config(api=url, prometheus=url, monitor_token="synthetic-monitor", telegram_token=MOCK_TOKEN,
                          telegram_origin=url, owner=OWNER, state_dir=root)
        self.start_observer()

    def start_observer(self):
        self.state = State(self.cfg.state_dir)
        self.addCleanup(self.state.close)
        self.observer = Observer(self.cfg, self.state)

    def restart(self):
        self.state.close()
        self.start_observer()

    def question(self, text):
        return answer(text, NOW, self.cfg.zone, self.observer.monitor, alert_window=self.cfg.window)

    def test_owner_private_only_and_persisted_offset(self):
        self.mock.payload = metrics(errors=2, cancelled=1, known=3)
        self.mock.updates = [
            update(1, "/summary", sender=99, chat=99), update(2, "/summary", chat=-4, chat_type="group"),
            update(3, "/summary", sender=23), update(4, "/summary", chat=23),
            update(5, "/summary", forward_origin={}), update(6, "Расход за последние 2 часа"),
        ]
        self.observer.poll(NOW)
        self.assertEqual(len(self.mock.messages), 1)
        text = self.mock.messages[0]
        for expected in ("17.12.2026 08:00:00–10:00:00 МСК", "2/7", "28.57%", "повторы: 1", "0.005 USD",
                         "3/8 попыток", "неполная сумма", "вход 240", "cache hit 0", "p95: 890 мс",
                         "search_notes: 4 OK / 1 ошибок"):
            self.assertIn(expected, text)
        auth_queries = [request for request in self.mock.requests if request[3] is not None]
        self.assertEqual(len(auth_queries), 1)
        self.assertEqual(auth_queries[0][2], {"from": ["2026-12-17T05:00:00Z"], "to": ["2026-12-17T07:00:00Z"]})
        self.restart()
        self.observer.poll(NOW)
        self.assertEqual(len(self.mock.messages), 1)
        self.assertEqual(self.state.data["offset"], 7)

    def test_response_incident_in_menu_and_diagnostics(self):
        incident = dict(started_at='2026-12-17T06:59:56.616Z', model='deepseek-chat', operation='agent_chat',
                        previous_tool='list_tasks', duration_ms=2104, http_status=200,
                        detail='incomplete_stream', retry_count=0, retry_status='success')
        self.mock.payload = dict(metrics(errors=1), errors_by_type={'invalid_response': 1},
                                 latest_invalid_response=incident)
        self.mock.updates = [update(1, '⚠️ Ошибки'), update(2, '🔍 Что происходит?')]
        self.observer.poll(NOW)
        self.assertEqual(len(self.mock.messages), 2)
        for text in self.mock.messages:
            for expected in ('17.12 09:59:56 МСК', 'Чат · deepseek-chat · HTTP 200 · 2104 мс',
                             'Список задач', 'Поток ответа завершился не полностью',
                             'Повтор вызова модели: успешен', 'ошибки: 1'):
                self.assertIn(expected, text)
        incident.update(detail=None, retry_status=None)
        self.assertIn('Точная причина не записана', self.question('/errors'))
        incident.update(retry_count=1)
        self.assertIn('Ошибка на повторной попытке', self.question('/errors'))

    def test_size_limit_scopes_and_legacy_event(self):
        event = dict(started_at='2026-12-17T06:59:00Z', detail='response_too_large')
        self.mock.payload = dict(metrics(errors=1), errors_by_type={'invalid_response': 1},
                                 latest_invalid_response=event)
        self.assertIn('Ответ превысил допустимый размер', self.question('/errors'))
        self.assertNotIn('лимит', self.question('/errors'))
        for kind, source, unit in [('stream_bytes', 'Поток SSE', 'байт'), ('event_chars', 'Событие SSE', 'симв.'),
                                   ('body_bytes', 'Ответ JSON', 'байт'), ('body_chars', 'Ответ JSON', 'симв.')]:
            event.update(size_limit_kind=kind, observed_size=64001, size_limit=64000)
            self.assertIn(f'{source}: получено 64 001 {unit}, лимит 64 000 {unit}', self.question('/errors'))
        for bad in ({'observed_size': 'private'}, {'observed_size': 64000}, {'size_limit_kind': ['private']},
                    {'size_limit': True}, {'detail': 'invalid_json'}):
            self.mock.payload['latest_invalid_response'] = {**event, **bad}
            text = self.question('/errors')
            self.assertNotIn('лимит', text)
            self.assertNotIn('private', text)

    def test_incident_never_echoes_arbitrary_fields_or_stale_time(self):
        event = dict.fromkeys(('model', 'operation', 'http_status', 'duration_ms', 'previous_tool',
                               'detail', 'retry_status', 'retry_count'), 'private-data')
        event['started_at'] = '2026-12-17T06:59:00Z'
        self.mock.payload = dict(metrics(errors=1), errors_by_type={'invalid_response': 1},
                                 latest_invalid_response=event)
        self.assertNotIn('private-data', self.question('/errors'))
        for at in (None, 'private-data', '2026-12-17T07:00:00Z', '2026-12-15T07:00:00Z'):
            event['started_at'] = at
            self.assertNotIn('Последняя ошибка', self.question('/errors'))

    def test_mobile_menu_round_trip(self):
        self.mock.updates = [update(1, '/start')]
        self.observer.poll(NOW)
        markup, = self.mock.keyboards
        self.assertTrue(markup['is_persistent'] and markup['resize_keyboard'])
        self.assertEqual(markup['keyboard'], [['📊 Состояние', '🔍 Что происходит?'],
                         ['💰 Расходы', '📈 Статистика'], ['📅 За сегодня', '📅 За вчера'],
                         ['⚠️ Ошибки', '❓ Помощь']])
        labels = sum(markup['keyboard'], [])
        self.mock.updates = [update(i, label) for i, label in enumerate(labels, 2)]
        self.observer.poll(NOW)
        self.assertEqual(len(self.mock.messages), 9)
        for reply, expected in zip(self.mock.messages[1:], ['Доступность', 'Активность AI', 'Расход:',
                '10.12.2026 10:00:00–17.12.2026 10:00:00', '17.12.2026 00:00:00', '16.12.2026 · МСК',
                'Доля ошибок без отмен', 'Помощь']):
            self.assertIn(expected, reply)
        self.assertEqual(self.mock.keyboards, [markup] * 9)

    def test_top_and_comparison_use_fixed_gets(self):
        top = self.question("Топ дорогих и медленных по ходам с 2026-12-01 по 2026-12-02")
        self.assertIn("Топ дорогих ходов", top)
        self.assertIn("Топ медленных ходов", top)
        self.assertIn("2/3 попыток · неполная сумма", top)
        self.assertIn("2026-12-03 00:00:00+03:00", top)
        self.assertEqual(len(self.mock.requests), 2)
        self.assertTrue(all(method == "GET" and path.endswith("/top") and q["group"] == ["turn"]
                            for method, path, q, _ in self.mock.requests))
        self.mock.by_window = lambda query: metrics(total=0, spend=None, p95=None) if query["to"] == ["2026-12-15T21:00:00Z"] else metrics()
        self.assertIn("попытки: 0 → 8", self.question("Сравни расход вчера"))

    def test_diagnostic_via_telegram_uses_configured_window(self):
        self.cfg = replace(self.cfg, window=185)
        self.restart()
        self.mock.payload = metrics(errors=2, cancelled=1, p95=15250)
        self.mock.payload["errors_by_type"] = {"http_429": 1, "timeout": 1}
        self.mock.scrape = "0"
        self.mock.updates = [update(1, "Что происходит?"), update(2, "«ЧТО  происходит, С СЕРВИСОМ?!»")]
        self.observer.poll(NOW)
        self.assertEqual(len(self.mock.messages), 2)
        self.assertEqual(self.mock.messages[0], self.mock.messages[1])
        for expected in ("17.12.2026 09:56:55–10:00:00 МСК",
                         "http_429: 1, timeout: 1", "28.57% (2/7)", "p95: 15250 мс",
                         "🟢 API — работает", "🔴 Сбор метрик Prometheus — проверка не пройдена"):
            self.assertIn(expected, self.mock.messages[0])
        queries = [q for method, path, q, _ in self.mock.requests if method == "GET" and path.endswith("/summary")]
        self.assertEqual(queries, [{"from": ["2026-12-17T06:56:55Z"], "to": ["2026-12-17T07:00:00Z"]}] * 2)

    def test_diagnostic_explicit_period_and_no_guessed_period(self):
        cases = (
            ("Что происходит с сервисом, за последние 2 часа?!", "2026-12-17T05:00:00Z", "2026-12-17T07:00:00Z"),
            ("Что происходит? Вчера.", "2026-12-15T21:00:00Z", "2026-12-16T21:00:00Z"),
            ("Что происходит с сервисом сегодня?", "2026-12-16T21:00:00Z", "2026-12-17T07:00:00Z"),
            ("Что происходит с сервисом с 2026-12-01 по 2026-12-02?", "2026-11-30T21:00:00Z", "2026-12-02T21:00:00Z"),
        )
        for text, start, end in cases:
            with self.subTest(text=text):
                self.mock.requests.clear()
                result = self.question(text)
                self.assertIn("Доступность · 10:00:00 МСК", result)
                self.assertEqual(self.mock.requests[0][2], {"from": [start], "to": [end]})
        self.mock.requests.clear()
        for text in ("Что происходит за прошлый год?", "Что происходит понедельник?", "Что происходит за 32 дня?"):
            self.assertIn("Не удалось определить период", self.question(text))
        self.assertEqual(self.mock.requests, [])

    def test_diagnostic_source_failure_and_empty_sample_are_distinct(self):
        self.mock.summary_failure = True
        self.mock.health = False
        self.mock.scrape = None
        result = self.question("Что происходит с сервисом")
        self.assertIn("Источник данных мониторинга недоступен", result)
        self.assertIn("🔴 API — проверка не пройдена", result)
        self.assertIn("⚪ Сбор метрик Prometheus — нет данных", result)
        self.assertNotIn("Обращений к AI не было", result)
        self.assertNotIn("Попытки LLM: 0", result)
        self.mock.summary_failure = False
        self.mock.payload = metrics(total=0, spend=None, p95=None)
        result = self.question("Что происходит?")
        self.assertIn("💤 Обращений к AI не было", result)
        self.assertNotIn("p95", result)
        self.assertNotIn("всё в порядке", result)
        self.mock.payload = metrics(errors=2, p95=None)
        self.mock.payload["errors_by_type"] = {"http_429": 1}
        self.assertIn("http_429: 1, нет данных о типе: 1", self.question("Что происходит?"))

    def test_regular_commands_keep_their_own_sources_and_period(self):
        self.assertIn("Я отвечаю только", self.question("/help"))
        self.assertEqual(self.mock.requests, [])
        self.assertIn("🟢 API — работает\n🟢 Сбор метрик Prometheus — работает", self.question("/status"))
        self.assertEqual([path for _, path, _, _ in self.mock.requests], ["/api/v1/health", "/api/v1/query"])
        self.mock.requests.clear()
        self.assertIn("Расход:", self.question("/summary"))
        self.assertEqual(len(self.mock.requests), 1)
        self.assertEqual(self.mock.requests[0][2], {"from": ["2026-12-16T21:00:00Z"], "to": ["2026-12-17T07:00:00Z"]})

    def test_no_data_errors_and_redirect(self):
        self.mock.payload = metrics(total=0, spend=None, p95=None)
        text = self.question("/summary вчера")
        self.assertIn("Попытки: 0", text)
        self.assertIn("p95 и доля ошибок: нет данных", text)
        self.mock.summary_failure = True
        self.assertIn("недоступен; чисел нет", self.question("/summary вчера"))
        self.mock.summary_failure = False
        self.mock.redirect = True
        self.assertIn("недоступен; чисел нет", self.question("/summary вчера"))
        self.assertFalse(any(path.endswith("/health") for _, path, _, _ in self.mock.requests))

    def test_zero_and_malformed_usage(self):
        self.mock.payload = metrics(spend=0)
        self.assertIn("Расход: 0 USD", self.question("расход"))
        self.mock.payload["cost_known_attempts"] = 0
        self.assertIn("недоступен; чисел нет", self.question("расход"))

    def test_period_rejected_without_fetch(self):
        for text in ("расход за прошлый год", "расход за 32 дня", "расход 2026-13-01", "расход за 0 часов"):
            self.assertIn("Не удалось определить период", self.question(text))
        self.assertEqual(self.mock.requests, [])

    def test_balance_authorization_and_snapshot_window(self):
        self.mock.updates = [update(1, '/balance', chat_type='group'), update(2, '/balance', sender=25),
                             update(3, '/balance', forward_origin={}), update(4, '/balance@my_bot')]
        self.observer.poll(NOW)
        requests = [r for r in self.mock.requests if r[1].endswith('/balance')]
        self.assertEqual(len(requests), 1)
        self.assertEqual(requests[0][2], {'from': ['2026-12-15T21:00:00Z'], 'to': ['2026-12-16T21:00:00Z']})
        reply, = self.mock.messages
        for expected in ('4.1035 USD', '-0.09013 USD', '16.12 00:02:10', '16.12 23:59:49', 'не расход'):
            self.assertIn(expected, reply)
        self.mock.balances[0].update(delta=None, from_at=None)
        self.assertIn('Изменение за 16.12.2026: нет данных', self.question('/balance'))
        self.mock.balances[0].update(currency='CNY', total_balance='0')
        self.assertIn('0 CNY', self.question('/balance'))

    def test_unavailable_or_invalid_balance_never_becomes_zero(self):
        original, = self.mock.balances
        for bad in [None, [], [original, original], [dict(original, total_balance='NaN')],
                    [dict(original, observed_at='2026-12-17T05:10:00Z')], [dict(original, from_at=None)],
                    [dict(original, to_at='2026-12-16T20:39:13Z')], [dict(original, currency='SECRET')]]:
            self.mock.balances = bad
            self.assertEqual(self.question('/balance'), '🏦 Баланс аккаунта DeepSeek: данные недоступны.')
        self.mock.balances = None
        self.observer.daily_tick(NOW)
        reply, = self.mock.messages
        self.assertIn('Сегодня: 0.005 USD', reply)
        self.assertIn('DeepSeek: данные недоступны', reply)

    def test_balance_alert_scheduler_threshold_restart_failure_and_recovery(self):
        self.cfg = replace(self.cfg, low_balance=Decimal('4.1035'))
        self.restart()
        self.observer.balance_tick(NOW)
        self.observer.balance_tick(NOW + timedelta(seconds=299))
        self.assertEqual(len([r for r in self.mock.requests if r[1].endswith('/balance')]), 1)
        self.restart()
        self.observer.balance_tick(NOW)
        saved = self.mock.balances
        self.mock.balances = None
        self.observer.balance_tick(NOW + timedelta(minutes=5))
        self.assertEqual(len(self.mock.messages), 1)
        self.assertIn('ПРЕДУПРЕЖДЕНИЕ: низкий баланс', self.mock.messages[0])
        self.mock.balances = saved
        saved[0].update(total_balance='12', observed_at=(NOW + timedelta(minutes=10)).isoformat())
        self.observer.balance_tick(NOW + timedelta(minutes=10))
        self.assertIn('ВОССТАНОВЛЕНИЕ: баланс', self.mock.messages[1])

    def test_monthly_cost_and_unknowns(self):
        self.mock.by_window = lambda q: {
            '2026-12-16T21:00:00Z': metrics(spend=0),
            '2026-12-15T21:00:00Z': metrics(spend=None),
            '2026-11-30T21:00:00Z': metrics(known=3),
        }[q['from'][0]]
        reply = self.question('/cost')
        for expected in ('Сегодня: 0 USD', 'Вчера: нет данных', 'С начала месяца: 0.005 USD · неполная сумма',
                         'цена 3/8, токены 5/8', 'не выписка'):
            self.assertIn(expected, reply)
        self.assertIn('Токены:', self.question('/cost вчера'))
        self.mock.summary_failure = True
        self.assertEqual(self.question('/cost').count('данные недоступны'), 3)

    def test_daily_schedule_failure_and_restart(self):
        self.observer.daily_tick(NOW - timedelta(hours=2))
        self.assertEqual(self.mock.requests, [])
        self.mock.summary_failure = True
        self.observer.daily_tick(NOW)
        self.assertEqual(self.mock.messages, [])
        self.mock.summary_failure = False
        self.observer.daily_tick(NOW)
        self.restart()
        self.observer.daily_tick(NOW + timedelta(minutes=3))
        self.assertEqual(len(self.mock.messages), 1)
        self.assertIn("Ежедневная сводка", self.mock.messages[0])
        for expected in ('-0.09013 USD', 'Сегодня:', 'Вчера:', 'С начала месяца:', 'не расход'):
            self.assertIn(expected, self.mock.messages[0])
        self.assertIn("2026-12-16 00:00:00+03:00; 2026-12-17 00:00:00+03:00", self.mock.messages[0])

    def test_operational_escalation_deescalation_and_recovery(self):
        self.mock.payload = metrics(total=22, errors=2, p95=18000)
        self.observer.alert_tick(NOW)
        self.assertIn("ПРЕДУПРЕЖДЕНИЕ: доля ошибок LLM", self.mock.messages[0])
        self.assertIn("ПРЕДУПРЕЖДЕНИЕ: задержка LLM p95", self.mock.messages[1])
        self.restart()
        self.observer.alert_tick(NOW + timedelta(seconds=15))
        self.assertEqual(len(self.mock.messages), 2)
        self.mock.payload = metrics(total=22, errors=4, p95=18000)
        self.observer.alert_tick(NOW + timedelta(seconds=30))
        self.assertIn("КРИТИЧНО: доля ошибок LLM", self.mock.messages[2])
        self.mock.payload = metrics(total=22, errors=2, p95=18000)
        self.observer.alert_tick(NOW + timedelta(seconds=45))
        self.assertIn("СНИЖЕНИЕ ДО ПРЕДУПРЕЖДЕНИЯ", self.mock.messages[3])
        self.mock.payload = metrics(total=0, spend=None, p95=None)
        self.observer.alert_tick(NOW + timedelta(seconds=60))
        self.assertEqual(len(self.mock.messages), 4)
        self.mock.payload = metrics()
        self.observer.alert_tick(NOW + timedelta(seconds=75))
        self.assertIn("ВОССТАНОВЛЕНИЕ: доля ошибок LLM", self.mock.messages[4])
        self.assertIn("ВОССТАНОВЛЕНИЕ: задержка LLM p95", self.mock.messages[5])

    def test_outage_and_missing_scrape_independent_of_model_data(self):
        self.mock.summary_failure = True
        self.mock.health = False
        self.mock.scrape = None
        self.observer.alert_tick(NOW)
        self.assertEqual(len(self.mock.messages), 0)
        self.restart()
        self.observer.alert_tick(NOW + timedelta(seconds=60))
        self.assertEqual(len(self.mock.messages), 2)
        self.assertIn("доступность API", self.mock.messages[0])
        self.assertIn("Нет подтверждённых данных Prometheus up", self.mock.messages[1])
        self.assertIn("нет данных", self.question("/status"))
        self.mock.health = True
        self.observer.alert_tick(NOW + timedelta(seconds=70))
        self.assertEqual(len(self.mock.messages), 3)
        self.mock.scrape = "1"
        self.observer.alert_tick(NOW + timedelta(seconds=80))
        self.assertIn("ВОССТАНОВЛЕНИЕ: доступность скрейпа", self.mock.messages[3])

    def test_budget_partial_lower_bound_and_recovery(self):
        self.cfg = replace(self.cfg, budget=Decimal("0.10"))
        self.restart()
        self.mock.payload = metrics(spend=0.08, known=3)
        self.observer.budget_tick(NOW)
        self.assertIn("ПРЕДУПРЕЖДЕНИЕ", self.mock.messages[0])
        self.assertIn("неполная сумма", self.mock.messages[0])
        self.mock.payload = metrics(spend=0.10, known=4)
        self.observer.budget_tick(NOW + timedelta(minutes=1))
        self.assertIn("КРИТИЧНО", self.mock.messages[1])
        self.restart()
        tomorrow = NOW + timedelta(days=1)
        self.mock.payload = metrics(spend=None)
        self.observer.budget_tick(tomorrow)
        self.mock.payload = metrics(spend=0.01, known=1)
        self.observer.budget_tick(tomorrow)
        self.assertEqual(len(self.mock.messages), 2)
        self.mock.payload = metrics(spend=0.01)
        self.observer.budget_tick(tomorrow)
        self.assertIn("ВОССТАНОВЛЕНИЕ", self.mock.messages[2])
        self.assertIn("2026-12-18 00:00:00+03:00", self.mock.messages[2])

    def test_telegram_failure_not_checkpointed(self):
        self.mock.send_failure = True
        self.mock.updates = [update(1, "Расход")]
        with self.assertLogs("observer", level="WARNING"):
            self.observer.poll(NOW)
        self.assertEqual(self.state.data["offset"], 0)
        self.mock.send_failure = False
        self.observer.poll(NOW)
        self.assertEqual(self.state.data["offset"], 2)
        self.assertEqual(len(self.mock.messages), 1)

    def test_alert_delivery_retry_and_single_state_writer(self):
        with self.assertRaises(BlockingIOError):
            State(self.cfg.state_dir)
        self.mock.send_failure = True
        self.mock.payload = metrics(errors=3)
        with self.assertLogs("observer", level="WARNING"):
            self.observer.alert_tick(NOW)
        self.assertNotIn("error-rate", self.state.data["alerts"])
        self.mock.send_failure = False
        self.observer.alert_tick(NOW)
        self.assertIn("КРИТИЧНО", self.mock.messages[0])

    def test_disabled_telegram_does_not_send_request(self):
        telegram = Telegram(replace(self.cfg, owner=0))
        self.assertFalse(telegram.enabled)
        with self.assertRaises(SourceError):
            telegram.poll(0)
        self.assertEqual(self.mock.requests, [])


class ConfigAndWindowTest(unittest.TestCase):
    def test_mock_requires_synthetic_credential(self):
        with patch.dict("os.environ", {"TELEGRAM_API_BASE_URL": "http://telegram-mock:8080",
                                       "TELEGRAM_BOT_TOKEN": "123456:example-token", "TELEGRAM_OWNER_ID": "42"}, clear=True):
            with self.assertRaisesRegex(ValueError, "synthetic token"):
                Config.env()

    def test_daily_config_and_dst_elapsed_window(self):
        with patch.dict("os.environ", {"OBSERVER_REPORT_TZ": "Europe/Berlin", "OBSERVER_REPORT_TIME": "13:45"}, clear=True):
            cfg = Config.env()
        self.assertEqual(cfg.report_time, time(13, 45))
        self.assertEqual(cfg.zone, ZoneInfo("Europe/Berlin"))
        spring = datetime(2026, 3, 29, 13, tzinfo=timezone.utc)
        start, end = window("summary за сутки", spring, cfg.zone)
        self.assertEqual(end - start, timedelta(days=1))
        start, end = window("summary 2026-03-29", spring + timedelta(days=1), cfg.zone)
        self.assertEqual(end - start, timedelta(hours=23))


if __name__ == "__main__":
    unittest.main()
