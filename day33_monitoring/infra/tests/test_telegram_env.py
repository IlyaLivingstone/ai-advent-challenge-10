#!/usr/bin/env python3
"""Tests for infra/inplace/telegram_env.sh; all Telegram responses are local mocks."""
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
INFRA = HERE.parent
SCRIPT = INFRA / "inplace" / "telegram_env.sh"
MOCK = HERE / "mock_tools.py"

TOKEN = "123456:SYNTHETIC-fixtureToken_33"
REGULAR_TOKEN = "123456:regularTokenFixture"
OWNER = "928374651"
ORIGIN = "http://127.0.0.1:18088"
DESCRIPTION = "do not print this description or webhook url"
USERNAME = "fixture_bot"
WEBHOOK_URL = "https://example.invalid/hook/secret"


class TelegramEnvTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="day33-telegram-")
        self.base = Path(self.tmp.name).resolve()
        self.bin = self.base / "bin"
        self.bin.mkdir()
        os.chmod(MOCK, 0o755)
        os.symlink(MOCK, self.bin / "curl")
        self.state_path = self.base / "state.json"
        self.write_state({})
        self.envfile = self.base / "runtime.env"

    def tearDown(self):
        self.tmp.cleanup()

    def write_state(self, state):
        state.setdefault("calls", [])
        state.setdefault("telegram_requests", [])
        state.setdefault("telegram_responses", {})
        self.state_path.write_text(json.dumps(state))

    def state(self):
        return json.loads(self.state_path.read_text())

    def write_env(self, text, mode=0o600):
        self.envfile.write_text(text)
        os.chmod(self.envfile, mode)

    def run_tool(self, command, *, expected_username=None):
        env = os.environ.copy()
        env["PATH"] = f"{self.bin}:{env['PATH']}"
        env["MOCK_STATE"] = str(self.state_path)
        if expected_username is not None:
            env["EXPECTED_BOT_USERNAME"] = expected_username
        return subprocess.run(
            ["bash", str(SCRIPT), command, str(self.envfile)],
            capture_output=True,
            env=env,
            timeout=30,
        )

    def assert_no_values(self, proc, values):
        combined = proc.stdout.decode(errors="replace") + proc.stderr.decode(errors="replace")
        for value in values:
            self.assertNotIn(value, combined)

    def test_status_missing_file_is_all_unset_and_no_network(self):
        proc = self.run_tool("status")
        self.assertEqual(proc.returncode, 0, proc.stderr.decode())
        output = proc.stdout.decode()
        self.assertIn("env_file=missing", output)
        self.assertIn("TELEGRAM_BOT_TOKEN=unset", output)
        self.assertIn("TELEGRAM_OWNER_ID=unset", output)
        self.assertIn("TELEGRAM_API_BASE_URL=unset", output)
        self.assertEqual(self.state()["telegram_requests"], [])

    def test_status_classifies_without_values_and_handles_crlf(self):
        self.write_env(
            f"TELEGRAM_BOT_TOKEN={TOKEN}\r\nTELEGRAM_OWNER_ID={OWNER}\r\nTELEGRAM_API_BASE_URL=https://api.telegram.org/\r\n"
        )
        proc = self.run_tool("status")
        self.assertEqual(proc.returncode, 0, proc.stderr.decode())
        output = proc.stdout.decode()
        self.assertIn("env_file=ok", output)
        self.assertIn("TELEGRAM_BOT_TOKEN=set", output)
        self.assertIn("TELEGRAM_OWNER_ID=set", output)
        self.assertIn("TELEGRAM_API_BASE_URL=official", output)
        self.assert_no_values(proc, (TOKEN, OWNER, "https://api.telegram.org"))
        self.assertEqual(self.state()["telegram_requests"], [])

    def test_status_invalid_owner_other_origin_and_mode(self):
        self.write_env(
            f"TELEGRAM_BOT_TOKEN={TOKEN}\nTELEGRAM_OWNER_ID=not-a-number\nTELEGRAM_API_BASE_URL=http://127.0.0.1:1\n",
            0o644,
        )
        proc = self.run_tool("status")
        self.assertEqual(proc.returncode, 0, proc.stderr.decode())
        output = proc.stdout.decode()
        self.assertIn("env_file=mode_not_0600", output)
        self.assertIn("TELEGRAM_BOT_TOKEN=set", output)
        self.assertIn("TELEGRAM_OWNER_ID=invalid", output)
        self.assertIn("TELEGRAM_API_BASE_URL=other", output)
        self.assert_no_values(proc, (TOKEN, "not-a-number", "http://127.0.0.1:1"))

    def test_status_owner_zero_is_invalid(self):
        self.write_env(f"TELEGRAM_OWNER_ID=0\n")
        proc = self.run_tool("status")
        self.assertEqual(proc.returncode, 0, proc.stderr.decode())
        self.assertIn("TELEGRAM_OWNER_ID=invalid", proc.stdout.decode())

    def test_preflight_custom_origin_uses_only_getme_and_getwebhookinfo(self):
        self.write_env(
            f"TELEGRAM_BOT_TOKEN={TOKEN}\nTELEGRAM_OWNER_ID={OWNER}\nTELEGRAM_API_BASE_URL={ORIGIN}\n"
        )
        self.write_state(
            {
                "telegram_responses": {
                    "getMe": {"ok": True, "result": {"is_bot": True, "username": USERNAME}},
                    "getWebhookInfo": {
                        "ok": True,
                        "result": {"url": WEBHOOK_URL, "pending_update_count": 3, "description": DESCRIPTION},
                    },
                }
            }
        )
        proc = self.run_tool("preflight")
        self.assertEqual(proc.returncode, 0, proc.stderr.decode())
        output = proc.stdout.decode()
        self.assertIn(f"getMe: ok, is_bot=true, username_present=true", output)
        self.assertIn("getWebhookInfo: ok, webhook_set=true, pending_updates_present=true", output)
        self.assert_no_values(proc, (TOKEN, OWNER, WEBHOOK_URL, DESCRIPTION, USERNAME, ORIGIN))
        self.assertEqual(self.state()["telegram_requests"], ["getMe", "getWebhookInfo"])

    def test_preflight_expected_username_matches_and_mismatches(self):
        self.write_env(
            f"TELEGRAM_BOT_TOKEN={TOKEN}\nTELEGRAM_OWNER_ID={OWNER}\nTELEGRAM_API_BASE_URL={ORIGIN}\n"
        )
        self.write_state(
            {
                "telegram_responses": {
                    "getMe": {"ok": True, "result": {"is_bot": True, "username": USERNAME}},
                    "getWebhookInfo": {"ok": True, "result": {"url": "", "pending_update_count": 0}},
                }
            }
        )
        proc = self.run_tool("preflight", expected_username="other_bot")
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("username_matches_expected=false", proc.stdout.decode())
        self.assertNotIn(USERNAME, proc.stdout.decode() + proc.stderr.decode())
        self.assertEqual(self.state()["telegram_requests"], ["getMe"])
        self.write_state(
            {
                "telegram_responses": {
                    "getMe": {"ok": True, "result": {"is_bot": True, "username": USERNAME}},
                    "getWebhookInfo": {"ok": True, "result": {"url": "", "pending_update_count": 0}},
                }
            }
        )
        proc = self.run_tool("preflight", expected_username=USERNAME)
        self.assertEqual(proc.returncode, 0, proc.stderr.decode())
        self.assertIn("username_matches_expected=true", proc.stdout.decode())
        self.assertEqual(self.state()["telegram_requests"], ["getMe", "getWebhookInfo"])

    def test_preflight_rejects_plain_token_on_custom_origin_before_network(self):
        self.write_env(
            f"TELEGRAM_BOT_TOKEN={REGULAR_TOKEN}\nTELEGRAM_OWNER_ID={OWNER}\nTELEGRAM_API_BASE_URL={ORIGIN}\n"
        )
        proc = self.run_tool("preflight")
        self.assertNotEqual(proc.returncode, 0)
        self.assertEqual(self.state()["telegram_requests"], [])
        self.assertIn("invalid configuration", proc.stderr.decode())
        self.assert_no_values(proc, (REGULAR_TOKEN, OWNER, ORIGIN))

    def test_preflight_rejects_missing_owner_and_bad_mode_before_network(self):
        self.write_env(f"TELEGRAM_BOT_TOKEN={TOKEN}\nTELEGRAM_API_BASE_URL={ORIGIN}\n")
        proc = self.run_tool("preflight")
        self.assertNotEqual(proc.returncode, 0)
        self.assertEqual(self.state()["telegram_requests"], [])
        self.write_env(
            f"TELEGRAM_BOT_TOKEN={TOKEN}\nTELEGRAM_OWNER_ID={OWNER}\nTELEGRAM_API_BASE_URL={ORIGIN}\n",
            0o644,
        )
        proc = self.run_tool("preflight")
        self.assertNotEqual(proc.returncode, 0)
        self.assertEqual(self.state()["telegram_requests"], [])
        self.assertIn("env_file=mode_not_0600", proc.stderr.decode())
        self.assert_no_values(proc, (TOKEN, OWNER, ORIGIN))

    def test_preflight_ok_false_does_not_print_description_or_url(self):
        self.write_env(
            f"TELEGRAM_BOT_TOKEN={TOKEN}\nTELEGRAM_OWNER_ID={OWNER}\nTELEGRAM_API_BASE_URL={ORIGIN}\n"
        )
        self.write_state(
            {
                "telegram_responses": {
                    "getMe": {"ok": False, "description": DESCRIPTION},
                }
            }
        )
        proc = self.run_tool("preflight")
        self.assertNotEqual(proc.returncode, 0)
        output = proc.stdout.decode() + proc.stderr.decode()
        self.assertIn("getMe: ok: false", output)
        self.assert_no_values(proc, (TOKEN, OWNER, ORIGIN, DESCRIPTION))
        self.assertEqual(self.state()["telegram_requests"], ["getMe"])

    def test_preflight_webhook_ok_false_and_invalid_response_are_sanitized(self):
        self.write_env(
            f"TELEGRAM_BOT_TOKEN={TOKEN}\nTELEGRAM_OWNER_ID={OWNER}\nTELEGRAM_API_BASE_URL={ORIGIN}\n"
        )
        self.write_state(
            {
                "telegram_responses": {
                    "getMe": {"ok": True, "result": {"is_bot": True, "username": USERNAME}},
                    "getWebhookInfo": {"ok": False, "description": DESCRIPTION},
                }
            }
        )
        proc = self.run_tool("preflight")
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("getWebhookInfo: ok: false", proc.stdout.decode())
        self.assert_no_values(proc, (TOKEN, OWNER, ORIGIN, DESCRIPTION, USERNAME))
        self.assertEqual(self.state()["telegram_requests"], ["getMe", "getWebhookInfo"])
        self.write_state(
            {
                "telegram_responses": {
                    "getMe": {"ok": True, "result": {"is_bot": True, "username": USERNAME}},
                    "getWebhookInfo": "not-json",
                }
            }
        )
        proc = self.run_tool("preflight")
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("getWebhookInfo: response: invalid", proc.stdout.decode())
        self.assert_no_values(proc, (TOKEN, OWNER, ORIGIN, USERNAME))

    def test_preflight_transport_failure_is_sanitized(self):
        self.write_env(
            f"TELEGRAM_BOT_TOKEN={TOKEN}\nTELEGRAM_OWNER_ID={OWNER}\nTELEGRAM_API_BASE_URL={ORIGIN}\n"
        )
        self.write_state({"telegram_responses": {"getMe": "TRANSPORT"}})
        proc = self.run_tool("preflight")
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("getMe: response: invalid", proc.stdout.decode())
        self.assert_no_values(proc, (TOKEN, OWNER, ORIGIN))


if __name__ == "__main__":
    unittest.main(verbosity=2)
