#!/usr/bin/env bash
# Safe read-only inspection of the operator-owned Telegram settings.
#
# Usage:
#   telegram_env.sh status [ENV_FILE]
#   telegram_env.sh preflight [ENV_FILE]
# Default ENV_FILE: /opt/second-brain/inplace/runtime.env
#
# The env file is parsed as data (never sourced). Values, token fragments,
# owner IDs, webhook URLs, raw API responses and descriptions are never printed.
set -euo pipefail

command=${1:-}
if [[ $# -gt 2 || ( $command != status && $command != preflight ) ]]; then
  printf 'Usage: %s status|preflight [ENV_FILE]\n' "${0##*/}" >&2
  exit 2
fi
envfile=${2:-/opt/second-brain/inplace/runtime.env}

exec python3 - "$command" "$envfile" <<'PY'
import json
import os
import re
import stat
import subprocess
import sys
from urllib.parse import urlsplit

command, envfile = sys.argv[1], sys.argv[2]
OFFICIAL = "https://api.telegram.org"
TOKEN_RE = re.compile(r"[0-9]{1,16}:[A-Za-z0-9_-]{1,200}")
SYNTHETIC_RE = re.compile(r"[0-9]{1,16}:SYNTHETIC-[A-Za-z0-9_-]{1,80}")
OWNER_RE = re.compile(r"[0-9]{1,19}")
KEY_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")


def read_env(path):
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        return "missing", {}
    except OSError:
        return "missing", {}
    if not stat.S_ISREG(st.st_mode):
        return "missing", {}
    file_state = "ok" if stat.S_IMODE(st.st_mode) == 0o600 else "mode_not_0600"
    try:
        data = open(path, "r", encoding="utf-8").read()
    except (OSError, UnicodeError):
        return file_state, {}
    values = {}
    for line in data.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if "=" not in line:
            continue
        key, raw = line.split("=", 1)
        key = key.strip()
        if not KEY_RE.fullmatch(key):
            continue
        value = raw.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ('"', "'"):
            value = value[1:-1]
        values[key] = value
    return file_state, values


def owner_state(values):
    value = values.get("TELEGRAM_OWNER_ID", "").strip()
    if not value:
        return "unset"
    if not OWNER_RE.fullmatch(value):
        return "invalid"
    number = int(value)
    return "set" if 0 < number <= 2**63 - 1 else "invalid"


def base_state(values):
    value = values.get("TELEGRAM_API_BASE_URL", "").strip()
    if not value:
        return "unset"
    return "official" if value.rstrip("/") == OFFICIAL else "other"


def origin(value):
    parsed = urlsplit(value)
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path not in {"", "/"}
        or parsed.query
        or parsed.fragment
    ):
        return None
    return value.rstrip("/")


def status():
    file_state, values = read_env(envfile)
    token = values.get("TELEGRAM_BOT_TOKEN", "").strip()
    print(f"env_file={file_state}")
    print(f"TELEGRAM_BOT_TOKEN={'set' if token else 'unset'}")
    print(f"TELEGRAM_OWNER_ID={owner_state(values)}")
    print(f"TELEGRAM_API_BASE_URL={base_state(values)}")
    return 0


def reject(message):
    print(message, file=sys.stderr)
    return 1


def call_telegram(api_origin, token, method):
    url = f"{api_origin}/bot{token}/{method}"
    escaped = url.replace("\\", "\\\\").replace('"', '\\"')
    config = f'url = "{escaped}"\n'.encode()
    try:
        proc = subprocess.run(
            ["curl", "-q", "--config", "-", "--silent", "--max-time", "10", "--noproxy", "*"],
            input=config,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=15,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0 or len(proc.stdout) > 1024 * 1024:
        return None
    try:
        def invalid_constant(_):
            raise ValueError("invalid JSON number")
        return json.loads(proc.stdout.decode("utf-8"), parse_constant=invalid_constant)
    except (UnicodeError, ValueError, RecursionError):
        return None


def preflight():
    file_state, values = read_env(envfile)
    if file_state != "ok":
        return reject(f"preflight: env_file={file_state}")
    token = values.get("TELEGRAM_BOT_TOKEN", "").strip()
    owner = values.get("TELEGRAM_OWNER_ID", "").strip()
    base_raw = values.get("TELEGRAM_API_BASE_URL", "").strip()
    if not TOKEN_RE.fullmatch(token):
        return reject("preflight: invalid configuration")
    if not OWNER_RE.fullmatch(owner) or not 0 < int(owner) <= 2**63 - 1:
        return reject("preflight: invalid configuration")
    api_origin = origin(base_raw) if base_raw else OFFICIAL
    if api_origin is None:
        return reject("preflight: invalid configuration")
    if api_origin != OFFICIAL and not SYNTHETIC_RE.fullmatch(token):
        return reject("preflight: invalid configuration")

    me = call_telegram(api_origin, token, "getMe")
    if me is None:
        print("getMe: response: invalid")
        return 1
    if not isinstance(me, dict) or me.get("ok") is not True:
        print("getMe: ok: false")
        return 1
    result = me.get("result")
    if (
        not isinstance(result, dict)
        or not isinstance(result.get("is_bot"), bool)
        or not isinstance(result.get("username"), str)
        or not result.get("username")
    ):
        print("getMe: response: invalid")
        return 1
    is_bot = result["is_bot"]
    username_present = bool(result.get("username"))
    extras = []
    expected = os.environ.get("EXPECTED_BOT_USERNAME", "").strip()
    matches = None
    if expected:
        matches = username_present and result["username"].lower() == expected.lstrip("@").lower()
        extras.append(f"username_matches_expected={'true' if matches else 'false'}")
    line = f"getMe: ok, is_bot={'true' if is_bot else 'false'}, username_present={'true' if username_present else 'false'}"
    if extras:
        line += ", " + ", ".join(extras)
    print(line)
    if not is_bot or (matches is False):
        return 1

    hook = call_telegram(api_origin, token, "getWebhookInfo")
    if hook is None:
        print("getWebhookInfo: response: invalid")
        return 1
    if not isinstance(hook, dict) or hook.get("ok") is not True:
        print("getWebhookInfo: ok: false")
        return 1
    result = hook.get("result")
    if not isinstance(result, dict):
        print("getWebhookInfo: response: invalid")
        return 1
    url = result.get("url", "")
    pending = result.get("pending_update_count", 0)
    if not isinstance(url, str) or type(pending) is not int or pending < 0:
        print("getWebhookInfo: response: invalid")
        return 1
    print(
        "getWebhookInfo: ok, "
        f"webhook_set={'true' if bool(url) else 'false'}, "
        f"pending_updates_present={'true' if pending > 0 else 'false'}"
    )
    return 0


if command == "status":
    sys.exit(status())
sys.exit(preflight())
PY
