#!/usr/bin/env python3
"""Disposable Day 32 V5 (eaad6c88) -> Day 33 V14 -> model-free V5 -> V14 check.

Also rehearse the V12 -> V13 SQL with synthetic E5 vectors inside a rolled-back
transaction. The old binary smoke check covers sessions and CRUD only: restoring
E5 requires a pre-V13 database backup, not merely restarting the previous API.

The stand uses one uniquely named pgvector/Postgres container on the chosen
Docker context (default: the isolated NAS) and two existing API jars:
Day 32 (V1-V5) and Day 33 (V1-V14). All data, accounts, passwords, tokens and
notes are synthetic. No VPS, Telegram, provider, Day 32 container or production
volume is contacted. The test container is removed on exit; Day 32 sources are
never edited.

Before running, build the jars without changing tracked files:
    (cd day32_product_agent && ./gradlew --no-daemon :backend:bootJar)   # V5 baseline at eaad6c88
    (cd day33_monitoring && ./gradlew --no-daemon :backend:bootJar)      # V14 candidate

Usage:
    python3 tests/upgrade_v5_v6.py [--context nas] [--old-jar PATH] [--new-jar PATH]
        [--observe-current-build]

Default mode is the final contract: the Web refresh cookie must keep working
in both directions (old cookie -> V14, V14 cookie -> V5), so t12's compatible
cookie name is required. `--observe-current-build` only records that known
pre-t12 cookie break and still verifies Flyway/data/session/history.
"""

import argparse
import hashlib
import ipaddress
import json
import os
import random
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.request import ProxyHandler, Request, build_opener
from uuid import uuid4
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
DAY33 = HERE.parent
REPO = DAY33.parent
sys.path.insert(0, str(HERE))
from acceptance import Api, note_write, require  # noqa: E402

DB = "day33_upgrade_qa"
DB_USER = "postgres"
DB_IMAGE = "pgvector/pgvector:0.8.1-pg16"
OPENER = build_opener(ProxyHandler({}))


def log(text):
    print(text, flush=True)


def run(cmd, *, input=None, timeout=120, ok=True):
    proc = subprocess.run(cmd, input=input, capture_output=True, text=True, timeout=timeout)
    if ok and proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "").strip().replace("\n", " ")[:500]
        raise RuntimeError(f"command failed ({Path(cmd[0]).name}): {detail}")
    return proc


def private_host(host):
    try:
        address = ipaddress.ip_address(socket.gethostbyname(host))
    except (OSError, ValueError):
        return None
    return str(address) if address.is_private or address.is_loopback else None


class Docker:
    def __init__(self, context):
        self.ctx = context
        self.prefix = ["docker", "--context", context]
        endpoint = run(self.prefix + ["context", "inspect", context, "--format",
                                      "{{.Endpoints.docker.Host}}"]).stdout.strip()
        if endpoint.startswith("ssh://"):
            target = endpoint[6:].split("/", 1)[0]
            props = subprocess.run(["ssh", "-G", target], capture_output=True, text=True, timeout=15)
            values = {}
            for line in props.stdout.splitlines():
                key, _, value = line.partition(" ")
                values.setdefault(key, value.strip())
            name = values.get("hostname") or target.split("@")[-1].split(":")[0]
        elif endpoint.startswith(("unix://", "npipe://")):
            name = "127.0.0.1"
        elif endpoint.startswith("tcp://"):
            name = endpoint[6:].split(":", 1)[0]
        else:
            raise RuntimeError("unsupported Docker context endpoint")
        address = private_host(name)
        if not address:
            raise RuntimeError("refusing a Docker context that is not loopback/private (VPS safety)")
        self.bind_ip = address

    def __call__(self, *args, **kwargs):
        return run(self.prefix + list(args), **kwargs)

    def sql(self, container, sql):
        return self("exec", "-i", container, "psql", "-X", "-U", DB_USER, "-d", DB, "-v", "ON_ERROR_STOP=1",
                    "-At", "-F", "|", input=sql).stdout.strip()


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class ApiProcess:
    def __init__(self, docker, jar, version, db_port, password, workdir, invite, monitor_token):
        self.port = free_port()
        env = {
            "PATH": os.environ.get("PATH", ""),
            "HOME": str(workdir),
            "SPRING_DATASOURCE_URL": f"jdbc:postgresql://{docker.bind_ip}:{db_port}/{DB}",
            "SPRING_DATASOURCE_USERNAME": DB_USER,
            "SPRING_DATASOURCE_PASSWORD": password,
            "BRAIN_INVITE": invite,
            "BRAIN_VERSION": version,
            "SERVER_ADDRESS": "127.0.0.1",
            "SERVER_PORT": str(self.port),
            "BRAIN_MODEL_DIR": "",
            "DEEPSEEK_API_KEY": "",
            "BRAIN_DEEPSEEK_BASE_URL": "http://127.0.0.1:9",
            "BRAIN_DEEPSEEK_MODEL": "deepseek-chat",
            "BRAIN_MONITOR_TOKEN": monitor_token,
            "DJL_CACHE_DIR": str(workdir / "djl"),
        }
        self.version = version
        self.base = f"http://127.0.0.1:{self.port}"
        self.log_path = workdir / f"api-{version}.log"
        self.log_file = open(self.log_path, "wb")
        self.proc = subprocess.Popen(["java", "-Xmx320m", "-jar", str(jar)], env=env, cwd=str(workdir),
                                     stdout=self.log_file, stderr=subprocess.STDOUT)

    def wait_ready(self, timeout=90):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if self.proc.poll() is not None:
                raise RuntimeError(f"API {self.version} exited early; log tail: {self.log_text()[-1200:]}")
            try:
                with OPENER.open(self.base + "/api/v1/health", timeout=3) as response:
                    payload = json.load(response)
                if payload.get("status") == "UP" and payload.get("version") == self.version:
                    return payload
            except (OSError, ValueError):
                pass
            time.sleep(0.4)
        raise TimeoutError(f"API {self.version} did not become ready; log tail: {self.log_text()[-1200:]}")

    def log_text(self):
        try:
            return self.log_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return ""

    def stop(self):
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(20)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait(10)
        try:
            self.log_file.close()
        except OSError:
            pass


def http(base, method, path, *, headers=None, body=None, expected=None):
    headers = dict(headers or {})
    data = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode()
        headers.setdefault("Content-Type", "application/json")
    request = Request(base + "/api/v1" + path, data=data, headers=headers, method=method)
    try:
        response = OPENER.open(request, timeout=30)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        raw = response.read()
        payload = None
        if raw:
            try:
                payload = json.loads(raw)
            except ValueError:
                payload = None
        status = response.code
        cookie = response.headers.get("Set-Cookie")
    if expected is not None:
        require(status == expected, f"{method} {path}: HTTP {status}, ожидался {expected}")
    return status, cookie, payload


def cookie_pair(set_cookie):
    require(isinstance(set_cookie, str) and "=" in set_cookie, "нет Set-Cookie")
    return set_cookie.split(";", 1)[0]


def cookie_attrs_ok(set_cookie):
    return all(part in set_cookie for part in ("HttpOnly", "SameSite=Strict", "Path=/api/v1/auth"))


def cookie_name(pair):
    return pair.split("=", 1)[0]


def refresh_web(base, pair):
    status, set_cookie, payload = http(base, "POST", "/auth/refresh", headers={"X-Client": "web", "Cookie": pair},
                                       body={})
    rotated = cookie_pair(set_cookie) if set_cookie else None
    return status, rotated, set_cookie, payload


def login_web(base, email, password):
    status, set_cookie, payload = http(base, "POST", "/auth/login", headers={"X-Client": "web"},
                                       body={"email": email, "password": password})
    require(status == 200, f"web login: HTTP {status}")
    return cookie_pair(set_cookie), set_cookie, payload


def refresh_android(base, token):
    return http(base, "POST", "/auth/refresh", headers={"X-Client": "android"},
                body={"refreshToken": token})


def jar_migrations(path):
    result = {}
    with ZipFile(path) as archive:
        for name in archive.namelist():
            if name.startswith("BOOT-INF/classes/db/migration/V") and name.endswith(".sql"):
                version = Path(name).name.split("__", 1)[0]
                result[version] = hashlib.sha256(archive.read(name)).hexdigest()
    return result


def sql_string(value):
    return "'" + value.replace("'", "''") + "'"


def data_counts(docker, container):
    row = docker.sql(container, "SELECT (SELECT count(*) FROM brain_users), (SELECT count(*) FROM notes), "
                               "(SELECT count(*) FROM tasks), (SELECT count(*) FROM conversation_turns);")
    return tuple(int(part) for part in row.split("|"))


def flyway_version(docker, container):
    if docker.sql(container, "SELECT to_regclass('public.flyway_schema_history') IS NOT NULL;") != "t":
        return ""
    return docker.sql(container, "SELECT version FROM flyway_schema_history WHERE success "
                                 "ORDER BY installed_rank DESC LIMIT 1;")


def v6_present(docker, container):
    row = docker.sql(container, "SELECT to_regclass('public.llm_attempt') IS NOT NULL, "
                               "to_regclass('public.llm_tool_execution') IS NOT NULL;")
    return row == "t|t"


def rehearse_bge_migration(docker, container, jar):
    # Use the packaged migrations, leaving the V5 database and Flyway history
    # untouched for the actual upgrade. Neither API process is running here.
    with ZipFile(jar) as archive:
        scripts = {Path(name).name.split('__', 1)[0]: archive.read(name).decode('utf-8')
                   for name in archive.namelist()
                   if name.startswith('BOOT-INF/classes/db/migration/V') and name.endswith('.sql')}
    to_v12 = '\n'.join(scripts[f'V{i}'] for i in range(6, 13))
    seed = """
        UPDATE notes SET private_note=false, status='READY', title='syntheticmetadata';
        INSERT INTO brain_chunks(owner_id,note_id,version,ordinal,passage,embedding)
        SELECT owner_id,id,version,0,text,array_fill(1::real,ARRAY[384])::vector FROM notes;
        UPDATE brain_task_search SET embeddings=ARRAY[array_fill(1::real,ARRAY[384])::vector], retry_at=NULL;
        SELECT count(*) FROM brain_chunks c CROSS JOIN brain_task_search t
        WHERE vector_dims(c.embedding)=384 AND vector_dims(t.embeddings[1])=384;
    """
    check = """
        SELECT count(*) FROM notes n
        JOIN brain_chunks c ON (c.owner_id,c.note_id,c.version)=(n.owner_id,n.id,n.version)
        JOIN brain_note_search m ON (m.owner_id,m.note_id,m.version)=(n.owner_id,n.id,n.version)
        JOIN tasks t ON (t.owner_id,t.note_id)=(n.owner_id,n.id)
        JOIN brain_task_search s ON (s.owner_id,s.task_id,s.version)=(t.owner_id,t.id,t.version)
        WHERE c.embedding IS NULL AND s.embeddings IS NULL AND m.embedding IS NULL
          AND s.retry_at IS NOT NULL AND m.retry_at IS NOT NULL AND n.search_terms='{}'::text[]
          AND c.passage=n.text AND c.lexemes @@ plainto_tsquery('simple',n.text)
          AND s.lexemes @@ plainto_tsquery('simple',t.title)
          AND m.lexemes @@ plainto_tsquery('simple','syntheticmetadata');
        SELECT string_agg(format_type(atttypid,atttypmod),',' ORDER BY attrelid::regclass::text)
        FROM pg_attribute WHERE attrelid IN ('brain_chunks'::regclass,'brain_note_search'::regclass,
                                            'brain_task_search'::regclass) AND attname IN ('embedding','embeddings');
        UPDATE notes SET private_note=true;
        SELECT (SELECT count(*) FROM brain_note_search)+(SELECT count(*) FROM brain_task_search)
               +(SELECT count(*) FROM brain_search_passages);
    """
    result = docker.sql(container, '\n'.join((r'\set QUIET on', 'BEGIN;', to_v12, seed,
                                              scripts['V13'], check, 'ROLLBACK;')))
    require(result.splitlines() == ['1', '1', 'vector(1024),vector(1024),vector(1024)[]', '0'],
            f'V12 → V13: неверные векторы, FTS или видимость: {result}')
    require(flyway_version(docker, container) == '5' and not v6_present(docker, container),
            'репетиция SQL изменила исходную схему V5')
    log('PASS: V12 → V13 SQL: E5 сброшен, 1024, FTS и очередь сохранены, приватные метаданные исключены')


def verify_data(api, token, state):
    note = api.call("GET", "/notes/" + state["note_id"], token=token)
    require(note["text"] == state["note_text"], "текст заметки потерян или изменён неожиданно")
    tasks = api.call("GET", "/tasks", token=token)
    task = next((item for item in tasks if item["id"] == state["task_id"]), None)
    require(task is not None and task["title"] == state["task_title"], "связанная задача потеряна")
    history = api.call("GET", "/conversations/" + state["thread"], token=token)
    require(any(turn["question"] == state["question"] and turn["reply"].get("text") == state["answer"]
                for turn in history), "история V5 потеряна")
    summaries = api.call("GET", "/conversations", token=token)
    require(any(item["threadId"] == state["thread"] for item in summaries), "thread пропал из списка историй")
    return note, task, history


def check_health(api_process, expect_version):
    payload = api_process.wait_ready()
    require(payload.get("status") == "UP", "health не UP")
    require(payload.get("version") == expect_version, "health.version не совпал с BRAIN_VERSION")
    status, _, version = http(api_process.base, "GET", "/version")
    require(status == 200 and isinstance(version, dict) and version.get("version") == expect_version,
            "/version не совпал с BRAIN_VERSION")
    return payload


def monitoring_api(api_process, token):
    end = datetime.now(timezone.utc).replace(microsecond=0)
    start = end - timedelta(hours=1)
    query = f"?from={start.isoformat().replace('+00:00', 'Z')}&to={end.isoformat().replace('+00:00', 'Z')}"
    path = "/internal/monitoring/v1/summary" + query
    for authorization, expected in ((None, 401), ("Bearer wrong-synthetic", 401), ("Bearer " + token, 200)):
        headers = {"Authorization": authorization} if authorization else {}
        request = Request(api_process.base + path, headers=headers)
        try:
            response = OPENER.open(request, timeout=10)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            status = response.code
            body = response.read()
        require(status == expected, f"internal monitoring: HTTP {status}, ожидался {expected}")
        if expected == 200:
            payload = json.loads(body)
            require("attempts" in payload and "errors" in payload, "неожиданный ответ internal monitoring")


class CookieChecker:
    def __init__(self, observe):
        self.observe = observe
        self.issues = []
        self.notes = []

    def require_final(self, condition, message):
        if condition:
            return
        if self.observe:
            self.notes.append(message)
            log("INCOMPATIBLE (текущая сборка): " + message)
        else:
            self.issues.append(message)

    def attrs(self, set_cookie, where):
        if not cookie_attrs_ok(set_cookie):
            self.issues.append(f"{where}: Set-Cookie без HttpOnly/SameSite=Strict/Path=/api/v1/auth")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--context", default=os.environ.get("UPGRADE_DOCKER_CONTEXT", "nas"))
    parser.add_argument("--old-jar", default=str(REPO / "day32_product_agent/backend/build/libs/second-brain.jar"))
    parser.add_argument("--new-jar", default=str(DAY33 / "backend/build/libs/second-brain.jar"))
    parser.add_argument("--observe-current-build", action="store_true",
                        help="record the pre-t12 cookie break instead of requiring portable cookie")
    args = parser.parse_args()
    old_jar, new_jar = Path(args.old_jar), Path(args.new_jar)
    for jar in (old_jar, new_jar):
        require(jar.is_file(), f"нет jar: {jar}")
    old_migrations, new_migrations = jar_migrations(old_jar), jar_migrations(new_jar)
    require("V6" not in old_migrations, "old jar не должен содержать V6")
    require({'V6', 'V7', 'V8', 'V9', 'V10', 'V11', 'V12', 'V13', 'V14'} <= set(new_migrations), 'new jar должен содержать V6, V7, V8, V9, V10, V11, V12, V13 и V14')
    require(all(old_migrations[v] == new_migrations[v] for v in ("V1", "V3", "V4", "V5")),
            "V1/V3/V4/V5 в jar различаются")
    log("PASS: baseline jar V5 без V6, candidate jar V14; V1/V3/V4/V5 совпадают")

    docker = Docker(args.context)
    cookie = CookieChecker(args.observe_current_build)
    invite = "synthetic-" + secrets.token_hex(12)
    monitor_token = "synthetic-monitor-" + secrets.token_hex(12)
    container = f"day33-upgrade-qa-db-{os.getpid()}-{secrets.token_hex(3)}"
    password = secrets.token_hex(18)
    processes = []
    workdir = Path(tempfile.mkdtemp(prefix="day33-upgrade-qa-"))
    try:
        examples = docker("ps", "-a", "--format", "{{.Names}}").stdout.splitlines()
        require(container not in examples, "случайное имя контейнера уже занято")
        started = False
        for _ in range(8):
            port = random.SystemRandom().randrange(20000, 45000)
            proc = docker("run", "-d", "--rm", "--pull=never", "--name", container,
                          "-e", "POSTGRES_USER=" + DB_USER, "-e", "POSTGRES_PASSWORD=" + password,
                          "-e", "POSTGRES_DB=" + DB, "-p", f"{docker.bind_ip}:{port}:5432", DB_IMAGE, ok=False)
            if proc.returncode == 0:
                started = True
                break
            detail = (proc.stderr or proc.stdout or "").lower()
            if "address already in use" in detail or "port is already allocated" in detail:
                continue
            raise RuntimeError("не удалось запустить временный Postgres: " +
                               (proc.stderr or proc.stdout or "").strip()[:400])
        require(started, "не удалось подобрать свободный порт для временного Postgres")
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            # The image runs a temporary Unix-socket-only server during initdb;
            # require the final TCP listener before talking to it.
            ready = docker("exec", container, "pg_isready", "-h", "127.0.0.1", "-U", DB_USER, "-d", DB,
                           ok=False).returncode == 0
            probe = docker("exec", container, "psql", "-X", "-U", DB_USER, "-d", DB, "-At", "-c",
                           "SELECT 1;", ok=False)
            if ready and probe.returncode == 0 and probe.stdout.strip() == "1":
                break
            time.sleep(0.5)
        else:
            raise TimeoutError("временный Postgres не готов")
        require(flyway_version(docker, container) == "", "база должна быть пустой до baseline")
        log("PASS: временный Postgres на изолированном Docker-контексте готов")

        # ---------- V5 baseline (Day 32, eaad6c88 code) ----------
        old = ApiProcess(docker, old_jar, "eaad6c88", port, password, workdir, invite, monitor_token)
        processes.append(old)
        check_health(old, "eaad6c88")
        require(flyway_version(docker, container) == "5", "Day32 не применил V5")
        require(not v6_present(docker, container), "V6-таблицы не должны существовать до V5")
        api_old = Api(old.base)
        web_email, web_password = f"web-{uuid4().hex}@example.test", uuid4().hex
        status, set_cookie, payload = http(old.base, "POST", "/auth/register",
                                           headers={"X-Client": "web"},
                                           body={"email": web_email, "password": web_password, "invite": invite},
                                           expected=200)
        old_cookie = cookie_pair(set_cookie)
        cookie.attrs(set_cookie, "Day32 register")
        require(cookie_name(old_cookie) == "brain_refresh", "ожидался cookie brain_refresh у Day32")
        android_email, android_password = f"android-{uuid4().hex}@example.test", uuid4().hex
        android = api_old.call("POST", "/auth/register", android=True,
                               body={"email": android_email, "password": android_password, "invite": invite})
        android_refresh = android["refreshToken"]
        token = android["accessToken"]
        note_id, task_id, thread = str(uuid4()), str(uuid4()), str(uuid4())
        note_body = note_write({"text": "Синтетическая заметка V5 для проверки обновления",
                                "title": "Upgrade V5", "tags": ["qa"], "category": "qa", "privateNote": True})
        note = api_old.call("PUT", "/notes/" + note_id, token=token, key=str(uuid4()), body=note_body)
        task_body = {"baseVersion": 0, "title": "Задача V5", "description": "Проверка отката",
                     "dueDate": "2028-12-24", "priority": "HIGH", "done": False, "noteId": note_id}
        task = api_old.call("PUT", "/tasks/" + task_id, token=token, key=str(uuid4()), body=task_body)
        question, answer = "Учебный вопрос V5", "Учебный ответ V5"
        reply = {"threadId": thread, "status": "ANSWER", "text": answer, "steps": [], "citations": []}
        assistant = {"status": "ANSWER", "text": answer, "candidates": [], "readOnly": False}
        docker.sql(container, (
            "INSERT INTO conversation_turns(id,owner_id,thread_id,question,reply,assistant_context,filters,"
            "read_only,note_versions,task_versions,proposal_id) VALUES("
            f"{sql_string(str(uuid4()))},{sql_string(android['userId'])},{sql_string(thread)},"
            f"{sql_string(question)},{sql_string(json.dumps(reply, ensure_ascii=False))}::jsonb,"
            f"{sql_string(json.dumps(assistant, ensure_ascii=False))},NULL,false,'{{}}'::jsonb,'{{}}'::jsonb,NULL);"
        ))
        state = {"note_id": note_id, "note_text": note_body["text"], "task_id": task_id, "task_title": "Задача V5",
                 "thread": thread, "question": question, "answer": answer}
        verify_data(api_old, token, state)
        counts_v5 = data_counts(docker, container)
        log("PASS: V5 baseline создает аккаунты, заметку, задачу и историю (только синтетика)")
        old.stop()
        processes.remove(old)
        rehearse_bge_migration(docker, container, new_jar)

        # ---------- Upgrade to V14 (Day 33) ----------
        new = ApiProcess(docker, new_jar, "day33-upgrade-qa", port, password, workdir, invite, monitor_token)
        processes.append(new)
        check_health(new, "day33-upgrade-qa")
        require(flyway_version(docker, container) == "14", "Day33 не применил V14")
        require(v6_present(docker, container), "V6-таблицы отсутствуют")
        require("now at version v14" in new.log_text() or "now at version 14" in new.log_text(),
                "в логе Day33 нет применения V14")
        require(data_counts(docker, container) == counts_v5, "V14 изменил число строк V5")
        api_new = Api(new.base)
        status, _, android_rotated = refresh_android(new.base, android_refresh)
        require(status == 200 and android_rotated.get("refreshToken"),
                "Android refresh token Day32 не принят после V14")
        android_refresh = android_rotated["refreshToken"]
        token = android_rotated["accessToken"]
        verify_data(api_new, token, state)
        monitoring_api(new, monitor_token)
        log("PASS: Day33 применил V14 без потери строк; Android-сессия Day32 и история продолжились")
        log("PASS: internal monitoring отвечает только с BRAIN_MONITOR_TOKEN (без/неверный — 401)")

        # Web cookie in the upgrade direction.
        login_pair, login_set_cookie, login_payload = login_web(new.base, web_email, web_password)
        new_name = cookie_name(login_pair)
        cookie.attrs(login_set_cookie, "Day33 login")
        cookie.require_final(new_name == cookie_name(old_cookie),
                             f"cookie name {cookie_name(old_cookie)!r} → {new_name!r} после V14")
        status, rotated, set_cookie, _ = refresh_web(new.base, old_cookie)
        if status == 200:
            require(rotated is not None and rotated != old_cookie, "cookie не ротирован после V14")
            cookie.attrs(set_cookie, "Day33 refresh")
            cookie_for_v14 = rotated
        else:
            cookie.require_final(False, f"старый Web cookie получил HTTP {status} после V14")
            cookie_for_v14 = login_pair
        # Also check the newly logged-in cookie can be refreshed.
        status, rotated2, set_cookie2, _ = refresh_web(new.base, cookie_for_v14)
        require(status == 200 and rotated2 and rotated2 != cookie_for_v14, "новый cookie V14 не обновился")
        cookie.attrs(set_cookie2, "Day33 second refresh")
        cookie_for_v14 = rotated2
        new.stop()
        processes.remove(new)

        # ---------- Model-free Day 32 compatibility only, NOT an E5 rollback ----------
        rollback = ApiProcess(docker, old_jar, "eaad6c88-rollback", port, password, workdir, invite, monitor_token)
        processes.append(rollback)
        check_health(rollback, "eaad6c88-rollback")
        text = rollback.log_text()
        require("Started BrainApplication" in text, "Day32 после V14 не стартовал")
        require("newer than the latest available migration" in text or "up to date" in text,
                "в логе отката нет ожидаемого Flyway-предупреждения/проверки")
        require(flyway_version(docker, container) == "14", "откат изменил историю Flyway")
        require(v6_present(docker, container), "откат удалил V6-таблицы")
        require(data_counts(docker, container) == counts_v5, "откат изменил число строк V5")
        api_rollback = Api(rollback.base)
        status, _, android_rotated = refresh_android(rollback.base, android_refresh)
        require(status == 200 and android_rotated.get("refreshToken"), "Android refresh после отката не принят")
        android_refresh = android_rotated["refreshToken"]
        token = android_rotated["accessToken"]
        verify_data(api_rollback, token, state)
        log("PASS: Day32 стартует на V14-БД (Flyway: version newer than latest, up to date), V6-таблицы сохранены")

        # V5 write after rollback must still work and survive the next V14.
        state["note_text"] = "Синтетическая правка после отката V5"
        body = dict(note_body, text=state["note_text"], baseVersion=1)
        updated = api_rollback.call("PUT", "/notes/" + note_id, token=token, key=str(uuid4()), body=body)
        require(updated["version"] == 2 and updated["text"] == state["note_text"], "запись заметки после отката")
        verify_data(api_rollback, token, state)

        # Web cookie in the rollback direction.
        status, rotated, set_cookie, _ = refresh_web(rollback.base, cookie_for_v14)
        if status == 200:
            require(rotated is not None and rotated != cookie_for_v14, "cookie не ротирован при откате")
            cookie.attrs(set_cookie, "Day32 rollback refresh")
            cookie_for_v5 = rotated
        else:
            cookie.require_final(False, f"Web cookie V14 получил HTTP {status} после отката")
            # In the pre-t12 build the original Day 32 cookie is still valid in the old app.
            status_old, old_rotated, old_set, _ = refresh_web(rollback.base, old_cookie)
            if status_old == 200:
                cookie_for_v5 = old_rotated
            else:
                cookie_for_v5, _, _ = login_web(rollback.base, web_email, web_password)
        # A cookie issued after rollback must keep working on V5.
        status, rotated, set_cookie, _ = refresh_web(rollback.base, cookie_for_v5)
        require(status == 200 and rotated and rotated != cookie_for_v5, "cookie после отката не обновился")
        cookie.attrs(set_cookie, "Day32 rollback second refresh")
        cookie_for_v5 = rotated
        rollback.stop()
        processes.remove(rollback)

        # ---------- Re-upgrade to V14, including the write made during rollback ----------
        final = ApiProcess(docker, new_jar, "day33-upgrade-qa-final", port, password, workdir, invite, monitor_token)
        processes.append(final)
        check_health(final, "day33-upgrade-qa-final")
        require(flyway_version(docker, container) == "14", "повторный V14 не видит историю 14")
        require(v6_present(docker, container), "V6-таблицы исчезли")
        require(data_counts(docker, container) == counts_v5, "повторный V14 изменил число строк V5")
        api_final = Api(final.base)
        status, _, android_rotated = refresh_android(final.base, android_refresh)
        require(status == 200 and android_rotated.get("refreshToken"), "Android refresh после повторного V14 не принят")
        token = android_rotated["accessToken"]
        verify_data(api_final, token, state)
        status, rotated, set_cookie, _ = refresh_web(final.base, cookie_for_v5)
        if status == 200:
            require(rotated and rotated != cookie_for_v5, "cookie не ротирован после повторного V14")
            cookie.attrs(set_cookie, "Day33 re-upgrade refresh")
        else:
            cookie.require_final(False, f"cookie отката получил HTTP {status} после повторного V14")
        log("PASS: повторный V14 сохранил данные, включая запись после отката, и сессии")
        final.stop()
        processes.remove(final)

        require(not cookie.issues, "cookie-совместимость не выполнена: " + "; ".join(cookie.issues))
        if cookie.notes:
            log("OBSERVED (ожидаемо до t12): " + "; ".join(cookie.notes))
            log("PASS (observe mode): V5 → V14 → V5 без модели на схеме V14 → V14: Flyway, данные, история, сессии; "
                "Web-cookie требует совместимого имени")
        else:
            log("PASS: V5 → V14 → V5 без модели на схеме V14 → V14: Flyway, данные, история, сессии и Web-cookie")
        return 0
    finally:
        for process in processes:
            try:
                process.stop()
            except Exception:
                pass
        if container:
            docker("rm", "-f", "-v", container, ok=False)
        try:
            import shutil
            shutil.rmtree(workdir, ignore_errors=True)
        except OSError:
            pass


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (RuntimeError, ValueError, TimeoutError) as exc:
        print("FAIL:", str(exc)[:1500], flush=True)
        sys.exit(1)
