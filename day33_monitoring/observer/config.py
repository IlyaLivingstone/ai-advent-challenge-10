from dataclasses import dataclass, field
from datetime import time
from decimal import Decimal, InvalidOperation
import os
import re
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo


def integer(name, default, minimum=1, maximum=2**63 - 1):
    value = int(os.getenv(name, str(default)))
    if not minimum <= value <= maximum:
        raise ValueError(f"bad {name}")
    return value


def decimal(name, default):
    value = Decimal(os.getenv(name, default))
    if not value.is_finite() or value < 0:
        raise ValueError(f"bad {name}")
    return value


def origin(value):
    parsed = urlsplit(value)
    if (parsed.scheme not in {"http", "https"} or not parsed.hostname
            or parsed.username is not None or parsed.password is not None
            or parsed.path not in {"", "/"} or parsed.query or parsed.fragment):
        raise ValueError("bad service origin")
    return value.rstrip("/")


@dataclass(frozen=True)
class Config:
    api: str = "http://api:8080"
    prometheus: str = "http://prometheus:9090"
    monitor_token: str = field(default="", repr=False)
    telegram_token: str = field(default="", repr=False)
    telegram_origin: str = "https://api.telegram.org"
    owner: int = 0
    state_dir: str = "/state"
    zone: ZoneInfo = field(default_factory=lambda: ZoneInfo("Europe/Moscow"))
    report_time: time = time(9)
    interval: int = 15
    window: int = 300
    min_attempts: int = 5
    warn: Decimal = Decimal("0.05")
    crit: Decimal = Decimal("0.15")
    slow_ms: int = 15000
    outage: int = 60
    budget: Decimal | None = None
    low_balance: Decimal | None = None
    balance_interval: int = 300

    @classmethod
    def env(cls):
        tg_origin = origin(os.getenv("TELEGRAM_API_BASE_URL", "https://api.telegram.org"))
        tg_token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
        owner = int(os.getenv("TELEGRAM_OWNER_ID", "").strip() or "0")
        if owner < 0 or owner > 2**63 - 1:
            raise ValueError("bad TELEGRAM_OWNER_ID")
        if tg_token and not re.fullmatch(r"[0-9]{1,16}:[A-Za-z0-9_-]{1,200}", tg_token):
            raise ValueError("bad TELEGRAM_BOT_TOKEN")
        if tg_origin != "https://api.telegram.org" and tg_token and not re.fullmatch(
                r"[0-9]{1,16}:SYNTHETIC-[A-Za-z0-9_-]{1,80}", tg_token):
            raise ValueError("custom Telegram origin requires a synthetic token")
        report_time = os.getenv("OBSERVER_REPORT_TIME", "09:00")
        if not re.fullmatch(r"[0-9]{2}:[0-9]{2}", report_time):
            raise ValueError("bad OBSERVER_REPORT_TIME")
        warn, crit = decimal("OBSERVER_ERROR_WARN_RATE", "0.05"), decimal("OBSERVER_ERROR_CRIT_RATE", "0.15")
        budget_set = bool(os.getenv("OBSERVER_DAILY_BUDGET_USD", "").strip())
        budget = decimal("OBSERVER_DAILY_BUDGET_USD", "0") if budget_set else None
        low_balance = (decimal("OBSERVER_LOW_BALANCE_USD", "0")
                       if os.getenv("OBSERVER_LOW_BALANCE_USD", "").strip() else None)
        if not (0 < warn < crit <= 1) or budget == 0:
            raise ValueError("bad alert thresholds")
        return cls(
            api=origin(os.getenv("OBSERVER_API_BASE_URL", "http://api:8080")),
            prometheus=origin(os.getenv("OBSERVER_PROMETHEUS_URL", "http://prometheus:9090")),
            monitor_token=os.getenv("BRAIN_MONITOR_TOKEN", "").strip(), telegram_token=tg_token,
            telegram_origin=tg_origin, owner=owner, state_dir=os.getenv("OBSERVER_STATE_DIR", "/state"),
            zone=ZoneInfo(os.getenv("OBSERVER_REPORT_TZ", "Europe/Moscow")),
            report_time=time.fromisoformat(report_time), interval=integer("OBSERVER_INTERVAL_SECONDS", 15),
            window=integer("OBSERVER_ALERT_WINDOW_SECONDS", 300, maximum=31 * 86400),
            min_attempts=integer("OBSERVER_ALERT_MIN_ATTEMPTS", 5), warn=warn, crit=crit,
            slow_ms=integer("OBSERVER_SLOW_P95_MS", 15000), outage=integer("OBSERVER_OUTAGE_SECONDS", 60),
            budget=budget,
            low_balance=low_balance,
            balance_interval=integer("OBSERVER_BALANCE_INTERVAL_SECONDS", 300, minimum=60, maximum=86400),
        )


CONFIG_ERRORS = (ValueError, KeyError, InvalidOperation)
