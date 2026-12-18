from datetime import datetime, timedelta, timezone
from decimal import Decimal
import fcntl
import json
import logging
import os
from pathlib import Path
import signal
from threading import Event
from time import monotonic

from clients import Monitoring, SourceError, Telegram
from config import CONFIG_ERRORS, Config
from report import (answer, balance_report, cost_line, cost_report, error_rate, fmt, local_window,
                    midnight, percent, summary, yesterday)

LOG = logging.getLogger("observer")
ALERT_NAMES = {"error-rate", "slow-p95", "api-health", "prometheus-scrape", "budget"}
LEVELS = {"ok", "warn", "crit"}


class State:
    def __init__(self, path):
        self.dir = Path(path)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.path = self.dir / "observer.json"
        self.lock = (self.dir / "observer.lock").open("a")
        try:
            fcntl.flock(self.lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            try:
                self.data = json.loads(self.path.read_text())
            except FileNotFoundError:
                self.data = {"offset": 0, "alerts": {}, "since": {}, "report_day": ""}
            if (not isinstance(self.data, dict) or type(self.data.get("offset")) is not int
                    or self.data["offset"] < 0 or not isinstance(self.data.get("report_day"), str)
                    or not isinstance(self.data.get("alerts"), dict) or not isinstance(self.data.get("since"), dict)
                    or type(self.data.get('balance_low', False)) is not bool
                    or any(key not in ALERT_NAMES or value not in LEVELS for key, value in self.data["alerts"].items())
                    or any(key not in ALERT_NAMES or type(value) is not int for key, value in self.data["since"].items())):
                raise ValueError("bad observer state")
        except BaseException:
            self.close()
            raise

    def close(self):
        self.lock.close()

    def save(self):
        # A single writer holds the lock for the process lifetime. No content/credentials go to disk.
        temp = self.dir / "observer.json.tmp"
        with temp.open("w") as output:
            json.dump(self.data, output, separators=(",", ":"), sort_keys=True)
            output.flush()
            os.fsync(output.fileno())
        temp.replace(self.path)
        directory = os.open(self.dir, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)


class Observer:
    def __init__(self, config, state, monitor=None, telegram=None):
        self.cfg = config
        self.state = state
        self.monitor = monitor if monitor is not None else Monitoring(config)
        self.telegram = telegram if telegram is not None else Telegram(config)
        self.next_balance = None

    def deliver(self, message):
        try:
            self.telegram.send(message)
            return True
        except SourceError:
            LOG.warning("Telegram delivery failed; will retry where applicable")
            return False

    def poll(self, now):
        try:
            updates = self.telegram.poll(self.state.data["offset"])
        except SourceError:
            LOG.warning("Telegram polling failed")
            return
        for update in updates:
            if update["update_id"] < self.state.data["offset"]:
                continue
            text = self.telegram.authorized_text(update)
            if text is not None:
                reply = answer(text, now, self.cfg.zone, self.monitor, alert_window=self.cfg.window)
                if not self.deliver(reply):
                    break
            self.state.data["offset"] = update["update_id"] + 1
            self.state.save()

    def transition(self, alert, level, title, detail):
        previous = self.state.data["alerts"].get(alert, "ok")
        if level is None or level == previous:
            return
        if level == "ok":
            caption = "ВОССТАНОВЛЕНИЕ"
        elif previous == "crit" and level == "warn":
            caption = "СНИЖЕНИЕ ДО ПРЕДУПРЕЖДЕНИЯ"
        else:
            caption = {"crit": "КРИТИЧНО", "warn": "ПРЕДУПРЕЖДЕНИЕ"}[level]
        if self.deliver(f"{caption}: {title}\n{detail}"):
            self.state.data["alerts"][alert] = level
            self.state.save()

    def outage(self, key, title, signal_status, detail, now):
        since = self.state.data["since"]
        stamp = int(now.timestamp())
        if signal_status is True:
            if key in since:
                del since[key]
                self.state.save()
            self.transition(key, "ok", title, f"{detail}\nПроверка: {now.astimezone(self.cfg.zone).isoformat(sep=' ', timespec='seconds')}.")
        else:
            if key not in since or since[key] > stamp:
                since[key] = stamp
                self.state.save()
            if stamp - since[key] >= self.cfg.outage:
                start = datetime.fromtimestamp(since[key], timezone.utc)
                window = local_window(start, now, self.cfg.zone)
                self.transition(key, "crit", title, f"{window}\n{detail}\nПорог: {self.cfg.outage} с.")

    def alert_tick(self, now):
        start = now - timedelta(seconds=self.cfg.window)
        header = local_window(start, now, self.cfg.zone)
        try:
            data = self.monitor.summary(start, now)
        except SourceError:
            data = None
        if data is not None:
            finished = data["successes"] + data["errors"]
            if finished >= self.cfg.min_attempts:
                rate = error_rate(data)
                level = "crit" if rate >= self.cfg.crit else "warn" if rate >= self.cfg.warn else "ok"
                detail = (f"{header}\nОшибки: {data['errors']}/{finished} без отмен ({percent(rate)}); "
                          f"предупреждение ≥{percent(self.cfg.warn)}, критично ≥{percent(self.cfg.crit)}.")
                self.transition("error-rate", level, "доля ошибок LLM", detail)
                p95 = data.get("duration_ms", {}).get("p95")
                if p95 is not None:
                    self.transition("slow-p95", "warn" if p95 >= self.cfg.slow_ms else "ok", "задержка LLM p95",
                                    f"{header}\np95: {fmt(p95)} мс; порог ≥{self.cfg.slow_ms} мс; завершено {finished} попыток без отмен.")

        alive = self.monitor.healthy()
        self.outage("api-health", "доступность API", alive,
                    "API health подтверждает UP." if alive else "API health не подтверждает UP; причина не определена.", now)
        scrape = self.monitor.scrape()
        detail = {True: "Prometheus up=1 для всех целей Second Brain.", False: "Не все цели Second Brain имеют Prometheus up=1.",
                  None: "Нет подтверждённых данных Prometheus up для целей Second Brain; состояние API по этому сигналу неизвестно."}
        self.outage("prometheus-scrape", "доступность скрейпа", scrape, detail[scrape], now)

        if self.cfg.budget is not None:
            self.budget_tick(now)

    def balance_tick(self, now):
        if self.next_balance is not None and now < self.next_balance:
            return
        self.next_balance = now + timedelta(seconds=self.cfg.balance_interval)
        try:
            usd = self.monitor.balance(*yesterday(now, self.cfg.zone), now).get('USD')
        except SourceError:
            return
        threshold = self.cfg.low_balance
        if usd is None or threshold is None:
            return
        low = usd['total'] <= threshold
        # A separate flag keeps the persisted alert names readable by earlier releases.
        if low != self.state.data.get('balance_low', False):
            title = 'ПРЕДУПРЕЖДЕНИЕ: низкий баланс' if low else 'ВОССТАНОВЛЕНИЕ: баланс'
            stamp = usd['observed'].astimezone(self.cfg.zone).isoformat(sep=' ', timespec='seconds')
            if self.deliver(f"{title} аккаунта DeepSeek\n{fmt(usd['total'])} USD на {stamp}. Порог ≤{fmt(threshold)} USD."):
                self.state.data['balance_low'] = low
                self.state.save()

    def budget_tick(self, now):
        start = midnight(now.astimezone(self.cfg.zone).date(), self.cfg.zone)
        if now <= start:
            return
        try:
            data = self.monitor.summary(start, now)
        except SourceError:
            return
        spend = data.get("cost_usd")
        if spend is None:
            return
        ratio = Decimal(spend) / self.cfg.budget
        level = "crit" if ratio >= 1 else "warn" if ratio >= Decimal("0.8") else "ok"
        previous = self.state.data["alerts"].get("budget", "ok")
        # Unknown attempts can only increase the spend, so never downgrade on partial coverage.
        order = {"ok": 0, "warn": 1, "crit": 2}
        if data["cost_known_attempts"] < data["attempts"] and order[level] < order[previous]:
            return
        self.transition("budget", level, "дневной бюджет LLM", f"{local_window(start, now, self.cfg.zone)}\n"
                        f"{cost_line(data)} Использовано не менее {percent(ratio)} из {fmt(self.cfg.budget)} USD. "
                        "Предупреждение ≥80%, критично ≥100%.")

    def daily_tick(self, now):
        local = now.astimezone(self.cfg.zone)
        day = local.date() - timedelta(days=1)
        if local.time() < self.cfg.report_time or self.state.data["report_day"] >= day.isoformat():
            return
        start, end = midnight(day, self.cfg.zone), midnight(local.date(), self.cfg.zone)
        try:
            data = self.monitor.summary(start, end)
        except SourceError:
            # Retry later without marking an empty/unavailable report as delivered.
            return
        financial = cost_report(now, self.cfg.zone, self.monitor, data)
        balance = balance_report(now, self.cfg.zone, self.monitor)
        if self.deliver(f"Ежедневная сводка Second Brain\n{local_window(start, end, self.cfg.zone)}\n{summary(data)}"
                        f"\n\n{financial}\n\n{balance}"):
            self.state.data["report_day"] = day.isoformat()
            self.state.save()


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    os.umask(0o077)
    stopping = Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: stopping.set())
    try:
        cfg = Config.env()
        telegram = Telegram(cfg)
        if not telegram.enabled:
            LOG.info("Telegram disabled: configure both token and owner; waiting without network requests")
            stopping.wait()
            return 0
        state = State(cfg.state_dir)
        try:
            observer = Observer(cfg, state, telegram=telegram)
            LOG.info("Observer started")
            while not stopping.is_set():
                started = monotonic()
                now = datetime.now(timezone.utc).replace(microsecond=0)
                observer.alert_tick(now)
                observer.balance_tick(now)
                observer.daily_tick(now)
                observer.poll(datetime.now(timezone.utc).replace(microsecond=0))
                stopping.wait(max(0.5, cfg.interval - (monotonic() - started)))
        finally:
            state.close()
    except CONFIG_ERRORS + (OSError, TypeError):
        # Credential-bearing input/URLs and any upstream payloads must stay out of logs.
        LOG.error("Invalid configuration or state, or state directory is not writable/unlocked")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
