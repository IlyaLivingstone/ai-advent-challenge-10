"""Fixed read-only monitoring endpoints; Telegram's only writes are owner notifications."""
from datetime import timezone
from decimal import Decimal, InvalidOperation
from http.client import HTTPException
import json
import re
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import build_opener, HTTPRedirectHandler, ProxyHandler, Request


class SourceError(Exception):
    """Never include the upstream response, credential, or URL."""


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


# Do not forward internal authorization or Telegram tokens to proxies or redirects.
HTTP = build_opener(ProxyHandler({}), NoRedirect())


def invalid_constant(_):
    raise ValueError("bad JSON number")


def fetch(url, *, token=None, post=None, timeout=4):
    headers = {"Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = None
    if post is not None:
        data = json.dumps(post).encode()
        headers["Content-Type"] = "application/json"
    try:
        with HTTP.open(Request(url, data=data, headers=headers), timeout=timeout) as response:
            raw = response.read(1024 * 1024 + 1)
        if len(raw) > 1024 * 1024:
            raise ValueError("response too large")
        payload = json.loads(raw, parse_float=Decimal, parse_constant=invalid_constant)
        if not isinstance(payload, dict):
            raise ValueError("bad response type")
        return payload
    except HTTPError as exc:
        exc.close()
        raise SourceError("upstream unavailable or invalid") from None
    except (OSError, URLError, HTTPException, ValueError, RecursionError, InvalidOperation):
        raise SourceError("upstream unavailable or invalid") from None


def utc(dt):
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def number(value):
    return type(value) in (int, Decimal) and 0 <= value <= Decimal("1e50")


def count(value):
    return type(value) is int and number(value)


def validate_summary(payload):
    fields = ("attempts", "successes", "errors", "cancelled", "turns", "retries",
              "usage_known_attempts", "cost_known_attempts")
    if not all(count(payload.get(field)) for field in fields):
        raise SourceError("invalid counters")
    attempts = payload["attempts"]
    if (attempts != payload["successes"] + payload["errors"] + payload["cancelled"]
            or any(payload[key] > attempts for key in fields[1:])):
        raise SourceError("inconsistent counters")
    for field in ("input_tokens", "output_tokens", "cache_hit_tokens", "cache_miss_tokens", "cost_usd"):
        value = payload.get(field)
        if value is not None and not (number(value) if field == "cost_usd" else count(value)):
            raise SourceError("invalid optional measure")
    for field in ("input_known_attempts", "output_known_attempts", "cache_hit_known_attempts", "cache_miss_known_attempts"):
        if field in payload and (not count(payload[field]) or payload[field] > attempts):
            raise SourceError("invalid optional coverage")
    if (payload.get("cost_usd") is None) != (payload["cost_known_attempts"] == 0):
        raise SourceError("inconsistent cost coverage")
    for field in ("duration_ms", "errors_by_type", "tools"):
        if not isinstance(payload.get(field, {}), dict):
            raise SourceError("invalid breakdown")
    for value in payload.get("duration_ms", {}).values():
        if value is not None and not number(value):
            raise SourceError("invalid duration")
    if any(not count(value) for value in payload.get("errors_by_type", {}).values()):
        raise SourceError("invalid error breakdown")
    for value in payload.get("tools", {}).values():
        if not isinstance(value, dict) or not all(count(value.get(k, 0)) for k in ("success", "error")):
            raise SourceError("invalid tool breakdown")
    return payload


class Monitoring:
    def __init__(self, config):
        self.config = config

    def _query(self, route, start, end, **params):
        if not self.config.monitor_token:
            raise SourceError("monitoring token missing")
        query = urlencode({"from": utc(start), "to": utc(end), **params})
        return fetch(f"{self.config.api}/internal/monitoring/v1/{route}?{query}",
                     token=self.config.monitor_token)

    def summary(self, start, end):
        return validate_summary(self._query("summary", start, end))

    def top(self, start, end, by, group, limit):
        if by not in ("cost", "duration") or group not in ("attempt", "turn") or not 1 <= limit <= 20:
            raise ValueError("invalid fixed top parameters")
        payload = self._query("top", start, end, by=by, group=group, limit=limit)
        items = payload.get("items")
        if not isinstance(items, list) or len(items) > limit:
            raise SourceError("invalid top response")
        for item in items:
            measure = "cost_usd" if by == "cost" else "duration_ms"
            if not isinstance(item, dict) or not number(item.get(measure)):
                raise SourceError("invalid top measure")
            if group == "turn" and (not count(item.get("attempts"))
                                    or not count(item.get("cost_known_attempts"))
                                    or item["cost_known_attempts"] > item["attempts"]):
                raise SourceError("invalid top coverage")
        return items

    def healthy(self):
        try:
            return fetch(f"{self.config.api}/api/v1/health").get("status") == "UP"
        except SourceError:
            return False

    def scrape(self):
        query = urlencode({"query": 'up{job="second-brain"}'})
        try:
            payload = fetch(f"{self.config.prometheus}/api/v1/query?{query}")
            data = payload.get("data")
            if payload.get("status") != "success" or not isinstance(data, dict):
                return None
            results = data.get("result")
            if data.get("resultType") != "vector" or not isinstance(results, list) or not results:
                return None
            values = [entry["value"][1] for entry in results]
            if any(value not in ("0", "1") for value in values):
                return None
            return all(value == "1" for value in values)
        except (SourceError, KeyError, IndexError, TypeError):
            return None


MENU = {
    '📊 Состояние': '/status', '🔍 Что происходит?': 'Что происходит?',
    '💰 Расходы': '/cost сегодня', '📈 Статистика': '/summary за 7 дней',
    '📅 За сегодня': '/summary сегодня', '📅 За вчера': '/summary вчера',
    '⚠️ Ошибки': '/errors сегодня', '❓ Помощь': '/help',
}
KEYBOARD = {'keyboard': [list(MENU)[i:i+2] for i in range(0, len(MENU), 2)],
            'resize_keyboard': True, 'is_persistent': True}


class Telegram:
    def __init__(self, config):
        self.config = config

    @property
    def enabled(self):
        return bool(self.config.telegram_token and self.config.owner)

    def _post(self, method, params):
        if not self.enabled:
            raise SourceError("Telegram disabled")
        payload = fetch(f"{self.config.telegram_origin}/bot{self.config.telegram_token}/{method}", post=params)
        if payload.get("ok") is not True:
            raise SourceError("Telegram rejected request")
        return payload.get("result")

    def poll(self, offset):
        result = self._post("getUpdates", {"offset": offset, "timeout": 0, "limit": 10,
                                           "allowed_updates": ["message"]})
        if not isinstance(result, list) or any(not isinstance(item, dict) or not count(item.get("update_id"))
                                               for item in result):
            raise SourceError("invalid updates")
        return sorted(result, key=lambda item: item["update_id"])

    def authorized_text(self, update):
        message = update.get("message")
        if not isinstance(message, dict):
            return None
        sender, chat = message.get("from"), message.get("chat")
        if not (isinstance(sender, dict) and isinstance(chat, dict) and sender.get("is_bot") is not True
                and type(sender.get("id")) is int and sender["id"] == self.config.owner
                and chat.get("type") == "private" and type(chat.get("id")) is int
                and chat["id"] == self.config.owner):
            return None
        if any(key in message for key in ("forward_origin", "forward_date", "via_bot")):
            return None
        text = message.get("text")
        if not isinstance(text, str):
            return None
        text = text.strip()
        return MENU.get(text, text)

    def send(self, text):
        # Leave room for emoji and prefer not to split metric rows.
        while text:
            size = len(text[:3900].encode('utf-16-le')[:7800].decode('utf-16-le', errors='ignore'))
            cut = text.rfind("\n", 0, size) if size < len(text) else size
            cut = cut if cut > 0 else size
            self._post("sendMessage", {"chat_id": self.config.owner, "text": text[:cut],
                                       "reply_markup": KEYBOARD,
                                       "link_preview_options": {"is_disabled": True}})
            text = text[cut:].lstrip("\n")
