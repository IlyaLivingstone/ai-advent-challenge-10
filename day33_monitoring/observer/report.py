"""Deterministic intent selection and formatting. No prompts are sent anywhere."""
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
import re

from clients import SourceError, number


HELP = (
    "🧠 Second Brain · Помощь\nЯ отвечаю только на вопросы о мониторинге.\n\n"
    "📊 Состояние — доступность сейчас\n🔍 Что происходит? — последние минуты\n"
    "💰 Расходы и ⚠️ Ошибки — за сегодня\n📈 Статистика — последние 7 дней\n\n"
    "/balance — баланс аккаунта DeepSeek и изменение за вчера\n"
    "/cost — расчёт за сегодня, вчера и текущий месяц\n\n"
    "Можно написать вручную:\n/status\n/summary вчера\n/cost за 2 часа\n"
    "/errors вчера\n/top cost 5 вчера\nСравни расход вчера\n\n"
    "Без периода сводка покажет сегодняшний день. Максимум — 31 день."
)
PERIOD_HELP = "Не удалось определить период. Пример: «вчера», «за 2 часа», «с 2026-12-01 по 2026-12-07» (даты включительно). Максимум — 31 день."
PERIOD = re.compile(r"(?<!\d)([0-9]{4}-[0-9]{2}-[0-9]{2})(?:\s+(?:по|до|\.\.)\s+([0-9]{4}-[0-9]{2}-[0-9]{2}))?(?!\d)")
RELATIVE = re.compile(r"(?:за\s+)?(?:последни\w+\s+)?([0-9]{1,6})\s*(минут\w*|час\w*|день|дня|дней|сут\w*|недел\w*|[mhdw]\b)")
DIAGNOSTIC = re.compile(r"^[\W_]*что[\W_]+происходит\b(?:[\W_]+с[\W_]+сервисом\b)?")
TOOL_NAMES = ("search_notes", "list_tasks", "count_tasks", "create_task", "update_task", "batch_tasks", "create_note")
ERROR_TYPES = ("http_429", "http_5xx", "http_4xx", "http_other", "timeout", "transport",
               "invalid_response", "refused", "other")
OPERATIONS = ("agent_intent", "agent_chat", "rag_answer", "note_enrich")
KNOWN_STATUS = ("success", "error", "cancelled")
RESPONSE_REASONS = {
    'invalid_json': 'Не удалось прочитать JSON в ответе',
    'invalid_utf8': 'Неверная кодировка ответа',
    'invalid_response_structure': 'Неожиданная структура ответа',
    'invalid_finish_reason': 'Неожиданный способ завершения ответа',
    'invalid_tool_call': 'Неверный формат вызова инструмента',
    'incomplete_stream': 'Поток ответа завершился не полностью',
    'response_too_large': 'Ответ превысил допустимый размер',
    'invalid_answer': 'Ответ не прошёл проверку приложения',
}
SIZE_LIMITS = {'stream_bytes': ('Поток SSE', 'байт'), 'event_chars': ('Событие SSE', 'симв.'),
               'body_bytes': ('Ответ JSON', 'байт'), 'body_chars': ('Ответ JSON', 'симв.')}
TOOL_LABELS = {'list_tasks': 'Список задач', 'count_tasks': 'Подсчёт задач', 'search_notes': 'Поиск заметок',
               'create_task': 'Подготовка создания задачи', 'update_task': 'Подготовка изменения задачи',
               'batch_tasks': 'Подготовка группы задач', 'create_note': 'Подготовка заметки и связанных задач'}
OP_LABELS = {'agent_chat': 'Чат', 'agent_intent': 'Определение намерения',
             'rag_answer': 'Ответ по базе знаний', 'note_enrich': 'Обработка заметки'}
UUID = re.compile(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")


def midnight(day, zone):
    return datetime.combine(day, time(), zone)


def local_window(start, end, zone):
    first, last = (dt.astimezone(zone).isoformat(sep=" ", timespec="seconds") for dt in (start, end))
    return f"Период [{first}; {last}) · {zone.key}"


def window(text, now, zone, *, require_explicit=False):
    now = now.astimezone(timezone.utc).replace(microsecond=0)
    today = now.astimezone(zone).date()
    dates = list(PERIOD.finditer(text))
    n = RELATIVE.search(text)
    if dates:
        if len(dates) != 1:
            raise ValueError("ambiguous date range")
        start, end = (date.fromisoformat(d) if d else None for d in dates[0].groups())
        start, end = midnight(start, zone), midnight((end or start) + timedelta(days=1), zone)
        # A current calendar date is known only up to the query time.
        end = min(end.astimezone(timezone.utc), now)
    elif n:
        scale = n[2][0]
        units = {"м": 60, "m": 60, "ч": 3600, "h": 3600, "н": 604800, "w": 604800}
        start, end = now - timedelta(seconds=int(n[1]) * units.get(scale, 86400)), now
    elif "позавчера" in text:
        start, end = midnight(today - timedelta(days=2), zone), midnight(today - timedelta(days=1), zone)
    elif "вчера" in text:
        start, end = midnight(today - timedelta(days=1), zone), midnight(today, zone)
    elif "прошлую неделю" in text:
        end_day = today - timedelta(days=today.weekday())
        start, end = midnight(end_day - timedelta(days=7), zone), midnight(end_day, zone)
    elif re.search(r"\b(?:за|последнюю) (?:неделю|сутки|час|день)\b", text):
        hours = 168 if "недел" in text else (1 if "за час" in text else 24)
        start, end = now - timedelta(hours=hours), now
    elif require_explicit and not re.fullmatch(r"(?:за )?сегодня", text):
        raise ValueError("unknown period")
    elif re.search(r"\b(?:за|с|по|до|последни\w*)\s", text) and not re.search(
            r"\b(?:за сегодня|по ходам|по попыткам|по длительности|по стоимости)\b", text):
        raise ValueError("unknown period")
    else:
        start, end = midnight(today, zone), now
    start, end = (dt.astimezone(timezone.utc) for dt in (start, end))
    if end <= start or end - start > timedelta(days=31):
        raise ValueError("bad range")
    return start, end


def fmt(value):
    if value is None:
        return "нет данных"
    if type(value) is int:
        return str(value)
    if value == 0:
        return "0"
    # Keep measured small nonzero values distinguishable from measured zero.
    if abs(value) < Decimal("0.00000001"):
        return format(value, ".6g")
    text = format(value, "f")
    return text.rstrip("0").rstrip(".") if "." in text else text


def error_rate(data):
    completed = data["successes"] + data["errors"]
    return Decimal(data["errors"]) / completed if completed else None


def percent(value):
    return "нет данных" if value is None else f"{value * 100:.2f}%"


def cost_line(data):
    total, known = data["attempts"], data["cost_known_attempts"]
    coverage = " · неполная сумма" if known and known < total else ""
    return f"Расход: {fmt(data.get('cost_usd'))} USD · стоимость известна для {known}/{total} попыток{coverage} (расчёт по тарифу)."


def yesterday(now, zone):
    today = now.astimezone(zone).date()
    return midnight(today - timedelta(days=1), zone), midnight(today, zone)


def balance_report(now, zone, monitor):
    start, end = yesterday(now, zone)
    try:
        balances = monitor.balance(start, end, now)
    except SourceError:
        return '🏦 Баланс аккаунта DeepSeek: данные недоступны.'
    lines = [f'🏦 Баланс аккаунта DeepSeek · {zone.key}']
    for currency, item in balances.items():
        stamp = item['observed'].astimezone(zone)
        lines.append(f"{fmt(item['total'])} {currency} на {stamp:%d.%m.%Y %H:%M:%S}")
        change = 'нет данных'
        if 'delta' in item:
            a, b = (item[key].astimezone(zone) for key in ('first', 'last'))
            change = f"{item['delta']:+f} {currency} ({a:%d.%m %H:%M:%S} → {b:%d.%m %H:%M:%S})"
        lines.append(f'Изменение за {start:%d.%m.%Y}: {change}')
    lines.append('Изменение баланса — не расход Second Brain: возможны пополнения, бонусы и другие приложения.')
    return '\n'.join(lines)


def cost_report(now, zone, monitor, previous=None):
    start, today = yesterday(now, zone)
    month = midnight(today.date().replace(day=1), zone)
    lines = ['💰 Second Brain · расчёт по токенам и тарифам, не выписка DeepSeek',
             f'На {now.astimezone(zone):%d.%m.%Y %H:%M:%S} · {zone.key}',
             'Покрытие среди сохранённых попыток:']
    periods = [('Сегодня', today, now), ('Вчера', start, today), ('С начала месяца', month, now)]
    if now - month > timedelta(days=30):
        lines.append('При хранении 30 дней начало месяца может не войти в расчёт.')
    cache = {(start, today): previous} if previous is not None else {}
    for label, left, right in periods:
        if left >= right:
            lines.append(f'{label}: период только начался, нет данных.')
            continue
        if (left, right) not in cache:
            try:
                cache[left, right] = monitor.summary(left, right)
            except SourceError:
                cache[left, right] = None
        data = cache[left, right]
        if data is None:
            lines.append(f'{label}: данные недоступны.')
        elif not data['attempts']:
            lines.append(f'{label}: нет записанных попыток, расход неизвестен.')
        else:
            n = data['attempts']
            known = data['cost_known_attempts']
            amount = fmt(data['cost_usd']) + ' USD' if known else 'нет данных'
            partial = ' · неполная сумма' if 0 < known < n else ''
            lines.append(f"{label}: {amount}{partial} · цена {known}/{n}, токены {data['usage_known_attempts']}/{n}")
    return '\n'.join(lines)


def tokens(data):
    total = data["attempts"]
    fields = (("вход", "input", "input_tokens"), ("выход", "output", "output_tokens"),
              ("cache hit", "cache_hit", "cache_hit_tokens"), ("cache miss", "cache_miss", "cache_miss_tokens"))
    parts = []
    partial = data["usage_known_attempts"] < total
    for label, kind, measure in fields:
        known = data.get(f"{kind}_known_attempts")
        value = data.get(measure)
        partial |= value is None or (known is not None and known < total)
        coverage = f" ({known}/{total})" if known is not None and known < total else ""
        parts.append(f"{label} {fmt(value)}{coverage}")
    return ("Токены: " + " · ".join(parts[:2]) + "\n" + " · ".join(parts[2:])
            + f"\nДанные по токенам: {data['usage_known_attempts']}/{total} попыток"
            + (" · суммы по известным значениям." if partial else "."))


def summary(data):
    total = data["attempts"]
    if not total and not data.get("tools"):
        return "💤 Обращений к AI не было.\nПопытки: 0 · Инструменты не запускались.\nРасход, токены, p95 и доля ошибок: нет данных."
    complete = data["successes"] + data["errors"]
    duration = data.get("duration_ms", {})
    durations = [f"{key} {fmt(duration[key])} мс" for key in ("p50", "p99", "max") if duration.get(key) is not None]
    errors = data.get("errors_by_type", {})
    error_parts = [f"{key}: {errors[key]}" for key in ERROR_TYPES if key in errors]
    tools = data.get("tools", {})
    tool_parts = [f"{key}: {tools[key].get('success', 0)} OK / {tools[key].get('error', 0)} ошибок"
                  for key in TOOL_NAMES if key in tools]
    return "\n".join([
        f"🤖 Попытки: {total} · ходы: {data['turns']} · повторы: {data['retries']}.",
        f"Успехи: {data['successes']} · ошибки: {data['errors']} · отмены: {data['cancelled']}.",
        f"Доля ошибок без отмен: {percent(error_rate(data))} ({data['errors']}/{complete}).",
        *(["Типы ошибок: " + ", ".join(error_parts) + "."] if error_parts else []),
        "\n💰 " + cost_line(data),
        tokens(data),
        "\n⏱ " + (f"p95: {fmt(duration['p95'])} мс" if duration.get("p95") is not None else "p95: нет данных")
        + (" · " + " · ".join(durations) if durations else "") + ".",
        "\n🛠 Инструменты: " + ("\n" + "\n".join(tool_parts) if tool_parts else "не запускались") + ".",
    ])


def compare(current, previous):
    output = []
    for label, now, before in (
            ("попытки", current["attempts"], previous["attempts"]),
            ("известный расход USD", current.get("cost_usd"), previous.get("cost_usd")),
            ("p95 мс", current.get("duration_ms", {}).get("p95"), previous.get("duration_ms", {}).get("p95")),
            ("повторы", current["retries"], previous["retries"])):
        output.append(f"{label}: {fmt(before)} → {fmt(now)}")
    return "Сравнение (предыдущий → текущий): " + "; ".join(output) + "."


def top_text(items, by, group):
    label = "дорогих" if by == "cost" else "медленных"
    entity = "ходов" if group == "turn" else "попыток"
    lines = [f"Топ {label} {entity} · только измеренные значения."]
    if group == "turn":
        lines.append("Время хода — сумма времени вызовов провайдера, не задержка для пользователя.")
    if not items:
        lines.append("Нет данных для ранжирования.")
    for i, item in enumerate(items, 1):
        identity = item.get("turn_id" if group == "turn" else "request_id")
        identity = identity if isinstance(identity, str) and UUID.fullmatch(identity) else "ID недоступен"
        op = item.get("operation")
        status = item.get("status")
        cost, duration = item.get("cost_usd"), item.get("duration_ms")
        cost = f"{fmt(cost)} USD" if number(cost) else "расход: нет данных"
        duration = f"{fmt(duration)} мс" if number(duration) else "время: нет данных"
        if group == "turn":
            detail = f"стоимость известна для {item['cost_known_attempts']}/{item['attempts']} попыток"
            if 0 < item['cost_known_attempts'] < item['attempts']:
                detail += " · неполная сумма"
        else:
            detail = " / ".join(value for value, allowed in ((op, OPERATIONS), (status, KNOWN_STATUS)) if value in allowed)
        value = f"{i}. {identity} · {cost} · {duration}"
        lines.append(value + (f" · {detail}" if detail else ""))
    return "\n".join(lines)


def zone_name(zone):
    return 'МСК' if zone.key == 'Europe/Moscow' else zone.key


def compact_window(start, end, zone):
    a, b = start.astimezone(zone), end.astimezone(zone)
    if a.time() == b.time() == time() and b.date() == a.date() + timedelta(days=1):
        return f'🗓 {a:%d.%m.%Y} · {zone_name(zone)}'
    if a.utcoffset() != b.utcoffset():
        return local_window(start, end, zone)
    fmt_end = '%H:%M:%S' if a.date() == b.date() else '%d.%m.%Y %H:%M:%S'
    return f'🕐 {a:%d.%m.%Y %H:%M:%S}–{b:{fmt_end}} {zone_name(zone)}'


def status_line(now, zone, monitor):
    health, scrape = monitor.healthy(), monitor.scrape()
    def signal(name, value):
        if value is None:
            return f'⚪ {name} — нет данных'
        return f'🟢 {name} — работает' if value else f'🔴 {name} — проверка не пройдена'
    return '\n'.join([f'Доступность · {now.astimezone(zone):%H:%M:%S} {zone_name(zone)}',
                      signal('API', health), signal('Сбор метрик Prometheus', scrape)])


def diagnostic(period, now, zone, monitor, alert_window):
    now = now.astimezone(timezone.utc).replace(microsecond=0)
    try:
        start, end = (window(period, now, zone, require_explicit=True) if period
                      else (now - timedelta(seconds=alert_window), now))
    except (ValueError, OverflowError):
        return PERIOD_HELP
    lines = ['🤖 Активность AI', compact_window(start, end, zone)]
    try:
        data = monitor.summary(start, end)
    except SourceError:
        lines.append("⚠️ Источник данных мониторинга недоступен. Типы ошибок, доля ошибок и p95: нет данных.")
    else:
        lines.append(error_details(data))
        p95 = data.get("duration_ms", {}).get("p95")
        if data['attempts']:
            lines.append(f"⏱ p95: {fmt(p95)} мс" if p95 is not None else "⏱ p95: нет данных")
        lines.extend(response_incident(data, start, end, zone))
    return '\n'.join(['🔍 Second Brain', status_line(now, zone, monitor), '', *lines])


def response_incident(data, start, end, zone):
    # Optional on older servers. Never echo arbitrary provider or tool strings.
    event = data.get('latest_invalid_response')
    if not data.get('errors_by_type', {}).get('invalid_response') or not isinstance(event, dict):
        return []
    try:
        at = datetime.fromisoformat(event['started_at'].replace('Z', '+00:00'))
        if at.tzinfo is None or not start <= at < end:
            return []
        local = at.astimezone(zone)
    except (AttributeError, KeyError, ValueError, OverflowError):
        return []
    def label(key, names, fallback=None):
        value = event.get(key)
        return names.get(value, fallback) if isinstance(value, str) else fallback

    context = [label('operation', OP_LABELS, 'AI')]
    if event.get('model') in ('deepseek-chat', 'deepseek-reasoner'):
        context.append(event['model'])
    http, ms = event.get('http_status'), event.get('duration_ms')
    if type(http) is int and 100 <= http <= 599:
        context.append(f'HTTP {http}')
    if type(ms) is int and 0 <= ms < 86400000:
        context.append(f'{ms} мс')
    lines = ['', 'Последняя ошибка обработки ответа', f'🕐 {local:%d.%m %H:%M:%S} {zone_name(zone)}',
             ' · '.join(context)]
    if tool := label('previous_tool', TOOL_LABELS):
        lines.append(f'✅ До ошибки: {tool}')
    lines.append('❌ ' + label('detail', RESPONSE_REASONS, 'Точная причина не записана'))
    size = label('size_limit_kind', SIZE_LIMITS)
    observed, limit = event.get('observed_size'), event.get('size_limit')
    if (event.get('detail') == 'response_too_large' and size and type(observed) is int
            and type(limit) is int and 0 < limit < observed < 2**63):
        source, unit = size
        # The reader stops at overflow, so this is not the final response length.
        lines.append(f'{source}: получено {observed:_} {unit}, лимит {limit:_} {unit}'.replace('_', ' '))
    retry = label('retry_status', {'success': 'успешен', 'error': 'ошибка', 'cancelled': 'отменён'})
    if retry:
        lines.append(f'🔄 Повтор вызова модели: {retry}')
    elif type(event.get('retry_count')) is int and event['retry_count'] > 0:
        lines.append('🔄 Ошибка на повторной попытке')
    else:
        lines.append('Повтор не зарегистрирован')
    return lines


def error_details(data):
    if not data['attempts']:
        return '💤 Обращений к AI не было.'
    completed = data['successes'] + data['errors']
    lines = [f"Попытки LLM: {data['attempts']} · ошибки: {data['errors']} · отмены: {data['cancelled']}"]
    errors = data.get('errors_by_type', {})
    known = [label for label in ERROR_TYPES if errors.get(label)]
    parts = [f'{"Обработка ответа" if label == "invalid_response" else label}: {errors[label]}' for label in known]
    missing = data['errors'] - sum(errors[label] for label in known)
    if missing > 0:
        parts.append(f'нет данных о типе: {missing}')
    if parts:
        lines.append('⚠️ ' + ', '.join(parts))
    denominator = f" ({data['errors']}/{completed})" if completed else ''
    lines.append(f'Доля ошибок без отмен: {percent(error_rate(data))}{denominator}')
    return '\n'.join(lines)


def answer(text, now, zone, monitor, *, alert_window):
    text = " ".join(text.lower().replace("ё", "е").split())
    if len(text) > 400:
        return HELP
    text = re.sub(r"^(/[a-z_]+)@[a-z0-9_]+(?=\s|$)", r"\1", text)
    if re.match(r"^/(?:help|start)(?: |$)", text) or not text:
        return HELP
    if text in ('/balance', 'баланс', 'баланс deepseek'):
        return balance_report(now, zone, monitor)
    if text == '/cost':
        return cost_report(now, zone, monitor)
    if match := DIAGNOSTIC.match(text):
        period = re.sub(r"^[\W_]+|[\W_]+$", "", text[match.end():])
        return diagnostic(period, now, zone, monitor, alert_window)
    if re.match(r"^/status(?: |$)", text) or re.search(r"(?:доступност|здоровье api|скрейп)", text):
        return '📊 Second Brain\n' + status_line(now, zone, monitor)
    top = bool(re.search(r"^/top\b|\bтоп\b|сам\w+ (?:дорог|медлен)|дорог\w+ обращ|медлен\w+ обращ", text))
    if not top and not re.search(r"^/(summary|cost|errors)\b|расход|стоимост|потрач|токен|p95|ошиб|повтор|инструмент|задерж|сводк|сравни|попыт|запрос", text):
        return HELP
    try:
        start, end = window(text, now, zone)
    except (ValueError, OverflowError):
        return PERIOD_HELP
    header = local_window(start, end, zone) if top else compact_window(start, end, zone)
    try:
        if top:
            group = "turn" if re.search(r"\bturn\b|по ходам|\bходов\b", text) else "attempt"
            cost, duration = (bool(re.search(pattern, text)) for pattern in (r"\bcost\b|дорог|стоимост", r"\bduration\b|медлен|длительност"))
            limit_match = re.search(r"(?:/top|\bтоп\b)(?: (?:cost|duration|turn|attempt))* ([0-9]{1,3})(?![0-9-])(?= |$)", text)
            limit = int(limit_match[1]) if limit_match else 5
            if not 1 <= limit <= 20:
                return "Размер топа — от 1 до 20."
            rankings = ["cost", "duration"] if cost == duration else ["cost" if cost else "duration"]
            return header + "\n" + "\n\n".join(top_text(monitor.top(start, end, by, group, limit), by, group) for by in rankings)
        current = monitor.summary(start, end)
    except SourceError:
        return f"{header}\nИсточник данных мониторинга недоступен; чисел нет."
    if text.split()[0] == '/cost':
        details = cost_line(current) + '\n\n' + tokens(current) if current['attempts'] else '💤 Обращений к AI не было.'
        return f'💰 Расходы AI\n{header}\n\n{details}'
    if text.split()[0] == '/errors' or re.match(r'^ошибки(?: |$)', text) and not re.search(r'сравн|повтор', text):
        return '\n'.join(['⚠️ Ошибки AI', header, '', error_details(current),
                          f'Повторы за период: {current["retries"]}', *response_incident(current, start, end, zone)])
    if re.search(r"сравн", text):
        previous = start - (end - start)
        previous_header = compact_window(previous, start, zone)
        try:
            before = monitor.summary(previous, start)
        except SourceError:
            return f"{header}\n{summary(current)}\n\nПредыдущий: {previous_header}\nИсточник данных недоступен."
        return (f"{header}\n{summary(current)}\n\nПредыдущий: {previous_header}\n"
                f"{summary(before)}\n{compare(current, before)}")
    return f"📈 Сводка Second Brain\n{header}\n\n{summary(current)}"
