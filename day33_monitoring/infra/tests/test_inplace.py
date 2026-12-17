#!/usr/bin/env python3
"""Isolated tests for the in-place second-brain deployment mechanism.

No Docker daemon, VPS, real database, network, GitHub or Telegram API is used.
The docker/git/curl/flock/sleep/timeout stand-ins are in mock_tools.py.
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
INFRA = HERE.parent
DAY33 = INFRA.parent
REPO = DAY33.parent
SOURCE = "https://github.com/IlyaLivingstone/ai-advent-challenge-10"
REPO_ID = "ilyalivingstone/ai-advent-challenge-10"

OLD_SHA = "a" * 40
NEW_SHA = "b" * 40
NEXT_SHA = "c" * 40
BAD_SHA = "d" * 40
ROLES = ("API", "WEB", "CADDY", "PROMETHEUS", "GRAFANA", "OBSERVER")
PROTOCOL_TOKEN = "ghs_fixtureNotARealToken_33"
DB_PASSWORD = "fixture-db-password-33"
INVITE = "fixture-invite-33"
DEEPSEEK_KEY = "fixture-deepseek-key-33"
MONITOR_TOKEN = "fixture-monitor-token-33"
GRAFANA_PASSWORD = "fixture-grafana-password-33"
SECRETS = (PROTOCOL_TOKEN, DB_PASSWORD, INVITE, DEEPSEEK_KEY, MONITOR_TOKEN, GRAFANA_PASSWORD)


def digest_for(sha, role):
    value = hashlib.sha256(f"digest:{sha}:{role}".encode()).hexdigest()
    return "sha256:" + value


def image_id_for(ref):
    return "sha256:" + hashlib.sha256(("image:" + ref).encode()).hexdigest()


def new_ref(sha, role):
    return f"ghcr.io/{REPO_ID}/day33-{role.lower()}@{digest_for(sha, role)}"


def old_ref(sha, role):
    return f"ghcr.io/{REPO_ID}/{role.lower()}@{digest_for(sha, role)}"


def add_image(state, ref, revision, source=SOURCE):
    state["images"][ref] = {
        "Id": image_id_for(ref),
        "Os": "linux",
        "Architecture": "amd64",
        "RepoDigests": [ref],
        "Config": {
            "Labels": {
                "org.opencontainers.image.revision": revision,
                "org.opencontainers.image.source": source,
            }
        },
    }


def write_file(path, content, mode=0o600):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content)
    os.chmod(path, mode)


class InplaceDeployTest(unittest.TestCase):
    maxDiff = None

    def prepare(
        self,
        *,
        new_sha=NEW_SHA,
        next_sha=None,
        fail_sha=None,
        fail_mode=None,
        main_sha=None,
        approval=True,
        old_run=21,
    ):
        self.tmp = tempfile.TemporaryDirectory(prefix="day33-inplace-")
        self.base = Path(self.tmp.name).resolve()
        self.root = self.base / "second-brain"
        self.root.mkdir()
        self.new_sha = new_sha
        self.next_sha = next_sha
        self.old_release = OLD_SHA + ".Legacy01"
        self.old_release_dir = self.root / "releases" / self.old_release
        self.old_release_dir.mkdir(parents=True)
        (self.root / "backups").mkdir()
        self.legacy_compose = self.root / "bootstrap" / "compose.yaml"
        self.legacy_caddy = self.root / "bootstrap" / "infra" / "Caddyfile"
        self.legacy_compose.parent.mkdir(parents=True)
        self.legacy_caddy.parent.mkdir(parents=True)
        shutil.copyfile(REPO / "day31_second_brain" / "compose.yaml", self.legacy_compose)
        shutil.copyfile(REPO / "day31_second_brain" / "infra" / "Caddyfile", self.legacy_caddy)
        os.chmod(self.legacy_compose, 0o600)
        os.chmod(self.legacy_caddy, 0o600)

        self.legacy_env = self.root / ".env"
        write_file(
            self.legacy_env,
            "\n".join(
                [
                    f"POSTGRES_PASSWORD={DB_PASSWORD}",
                    f"BRAIN_INVITE={INVITE}",
                    f"DEEPSEEK_API_KEY={DEEPSEEK_KEY}",
                    "BRAIN_SITE=http://:80",
                    "BRAIN_BIND=127.0.0.1",
                    "BRAIN_HTTP_PORT=18031",
                    "BRAIN_HTTPS_PORT=18431",
                    f"BRAIN_MODEL_HOST_DIR={self.root / 'models'}",
                ]
            )
            + "\n",
        )
        write_file(self.root / "runtime-env-path", f"{self.legacy_env}\n")
        write_file(self.root / "repository", REPO_ID + "\n")
        write_file(self.root / "site-host", "brain.upikapps.ru\n")
        write_file(self.root / "current", f"{OLD_SHA} {old_run} {self.old_release}\n")
        write_file(
            self.old_release_dir / "release.env",
            "\n".join(
                [
                    f"API_IMAGE={old_ref(OLD_SHA, 'API')}",
                    f"WEB_IMAGE={old_ref(OLD_SHA, 'WEB')}",
                    f"BRAIN_VERSION={OLD_SHA}",
                ]
            )
            + "\n",
        )

        bootstrap = subprocess.run(
            [
                "bash",
                str(INFRA / "inplace" / "bootstrap.sh"),
                "--target",
                str(self.root),
                "--no-system",
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(bootstrap.returncode, 0, bootstrap.stderr)

        self.runtime_env = self.root / "inplace" / "runtime.env"
        write_file(
            self.runtime_env,
            "\n".join(
                [
                    f"BRAIN_MONITOR_TOKEN={MONITOR_TOKEN}",
                    f"GRAFANA_ADMIN_PASSWORD={GRAFANA_PASSWORD}",
                    "GRAFANA_PORT=3033",
                    "TELEGRAM_API_BASE_URL=https://api.telegram.org",
                ]
            )
            + "\n",
        )
        self.runtime_bytes = self.runtime_env.read_bytes()
        if approval:
            write_file(self.root / "inplace" / "transition.approved", new_sha + "\n")

        self.mock_bin = self.base / "bin"
        self.mock_bin.mkdir()
        mock = HERE / "mock_tools.py"
        os.chmod(mock, 0o755)
        for name in ("docker", "curl", "git", "flock", "sleep", "timeout"):
            os.symlink(mock, self.mock_bin / name)

        self.state_path = self.base / "state.json"
        state = self.make_state(
            new_sha=new_sha, next_sha=next_sha, fail_sha=fail_sha, fail_mode=fail_mode, main_sha=main_sha
        )
        self.write_state(state)

    def make_state(self, *, new_sha, next_sha, fail_sha, fail_mode, main_sha):
        state = {
            "images": {},
            "containers": {},
            "calls": [],
            "violations": [],
            "active_version": OLD_SHA,
            "main_sha": main_sha if main_sha is not None else new_sha,
            "fail_sha": fail_sha,
            "fail_mode": fail_mode,
            "legacy_caddy_ref": "caddy:2.10.2-alpine",
        }
        add_image(state, old_ref(OLD_SHA, "API"), OLD_SHA)
        add_image(state, old_ref(OLD_SHA, "WEB"), OLD_SHA)
        for role in ROLES:
            add_image(state, new_ref(new_sha, role), new_sha)
        if next_sha:
            for role in ROLES:
                add_image(state, new_ref(next_sha, role), next_sha)
        caddy_ref = "caddy:2.10.2-alpine"
        state["images"][caddy_ref] = {
            "Id": image_id_for(caddy_ref),
            "Os": "linux",
            "Architecture": "amd64",
            "RepoDigests": [],
            "Config": {"Labels": {}},
        }
        db_full = hashlib.sha256(("db:" + OLD_SHA).encode()).hexdigest()
        state["db"] = {"id": db_full, "short_id": db_full[:12]}
        db_image = "sha256:" + hashlib.sha256(b"db-image").hexdigest()
        legacy_compose = str(self.legacy_compose)
        bootstrap = str(self.root / "bootstrap")

        def old_container(service, image, mounts):
            return {
                "id": hashlib.sha256(f"legacy:{service}".encode()).hexdigest(),
                "image": image,
                "status": "running",
                "health": "healthy" if service != "observer" else "",
                "project": "second-brain",
                "service": service,
                "workdir": bootstrap,
                "configs": legacy_compose,
                "mounts": mounts,
            }

        state["containers"]["db"] = {
            "id": db_full,
            "image": db_image,
            "status": "running",
            "health": "healthy",
            "project": "second-brain",
            "service": "db",
            "workdir": bootstrap,
            "configs": legacy_compose,
            "mounts": ["volume:second-brain_db_data:/var/lib/postgresql/data"],
        }
        state["containers"]["api"] = old_container(
            "api", state["images"][old_ref(OLD_SHA, "API")]["Id"], ["bind::/models"]
        )
        state["containers"]["web"] = old_container(
            "web", state["images"][old_ref(OLD_SHA, "WEB")]["Id"], []
        )
        state["containers"]["caddy"] = old_container(
            "caddy",
            state["images"][caddy_ref]["Id"],
            [
                "bind::/etc/caddy/Caddyfile",
                "volume:second-brain_caddy_data:/data",
                "volume:second-brain_caddy_config:/config",
            ],
        )
        return state

    def state(self):
        return json.loads(self.state_path.read_text())

    def write_state(self, state):
        self.state_path.write_text(json.dumps(state, sort_keys=True, indent=2))

    def payload(self, sha, run, *, marker="SECOND_BRAIN_DEPLOY_V1", digests=None, crlf=False):
        digests = digests or {role: digest_for(sha, role) for role in ROLES}
        lines = [marker, f"SHA={sha}", f"RUN={run}"]
        lines.extend(f"DIGEST_{role}={digests[role]}" for role in ROLES)
        lines.extend(["ACTOR=fixture-actor", f"TOKEN={PROTOCOL_TOKEN}"])
        data = "\n".join(lines) + "\n"
        return data.replace("\n", "\r\n").encode() if crlf else data.encode()

    def deploy(self, payload):
        env = os.environ.copy()
        env["PATH"] = f"{self.mock_bin}:{env['PATH']}"
        env["MOCK_STATE"] = str(self.state_path)
        return subprocess.run(
            ["bash", str(self.root / "inplace" / "deploy.sh")],
            input=payload,
            capture_output=True,
            env=env,
            timeout=180,
        )

    def assert_no_secrets(self, proc):
        combined = proc.stdout.decode(errors="replace") + proc.stderr.decode(errors="replace")
        for secret in SECRETS:
            self.assertNotIn(secret, combined)

    def compose_up_calls(self, state):
        calls = []
        for call in state["calls"]:
            argv = call["argv"]
            if call["tool"] == "docker" and "compose" in argv and "up" in argv:
                calls.append(call)
        return calls

    def cleanup(self):
        if hasattr(self, "tmp"):
            self.tmp.cleanup()

    def tearDown(self):
        self.cleanup()

    def test_first_transition_success_and_old_deploy_blocked(self):
        self.prepare()
        legacy_before = (self.legacy_compose.read_bytes(), self.legacy_caddy.read_bytes())
        proc = self.deploy(self.payload(NEW_SHA, 9001))
        self.assertEqual(proc.returncode, 0, proc.stderr.decode())
        self.assertIn("deployed", proc.stdout.decode())
        self.assert_no_secrets(proc)
        state = self.state()
        self.assertEqual(state["violations"], [])
        self.assertEqual(state["active_version"], NEW_SHA)
        self.assertEqual(state["containers"]["db"]["id"], state["db"]["id"])
        self.assertEqual(
            state["containers"]["api"]["image"], state["images"][new_ref(NEW_SHA, "API")]["Id"]
        )
        self.assertEqual(state["containers"]["web"]["image"], state["images"][new_ref(NEW_SHA, "WEB")]["Id"])
        self.assertEqual(state["containers"]["caddy"]["image"], state["images"][new_ref(NEW_SHA, "CADDY")]["Id"])
        self.assertIn("prometheus", state["containers"])
        self.assertIn("grafana", state["containers"])
        self.assertIn("observer", state["containers"])
        self.assertNotIn("bind::/etc/caddy/Caddyfile", state["containers"]["caddy"]["mounts"])
        self.assertIn("volume:second-brain_observer_data:/state", state["containers"]["observer"]["mounts"])

        current = (self.root / "current").read_text().split()
        self.assertEqual(current[0], "day33-inplace-v1")
        self.assertEqual(current[1], NEW_SHA)
        self.assertEqual(current[2], "9001")
        release_name = current[3]
        self.assertTrue(release_name.startswith(NEW_SHA + "."))
        release_dir = self.root / "releases" / release_name
        for name in ("compose.yaml", "compose.sha256", "release.env"):
            self.assertTrue((release_dir / name).is_file(), name)
        self.assertTrue((self.root / "backups" / f"before-{release_name}.dump").is_file())
        self.assertEqual((self.root / "inplace" / "previous").read_text(), f"{OLD_SHA} 21 {self.old_release}\n")
        self.assertEqual(self.runtime_env.read_bytes(), self.runtime_bytes)
        self.assertEqual((self.legacy_compose.read_bytes(), self.legacy_caddy.read_bytes()), legacy_before)

        calls = self.compose_up_calls(state)
        self.assertTrue(calls)
        up_index = state["calls"].index(calls[0])
        backup_index = next(
            i for i, call in enumerate(state["calls"]) if "pg_dump" in " ".join(call["argv"])
        )
        self.assertLess(backup_index, up_index)
        self.assertIn("internal", " ".join(state.get("curls", [])))
        self.assertIn("actuator", " ".join(state.get("curls", [])))
        self.assertIn("127.0.0.1:3033", " ".join(state.get("curls", [])))
        self.assertIsNone(
            re.match(r"^[0-9a-f]{40} [1-9][0-9]{0,14} [0-9a-f]{40}\.[A-Za-z0-9]+$", " ".join(current))
        )

    def test_stale_run_is_skipped(self):
        self.prepare()
        proc = self.deploy(self.payload(NEW_SHA, 9001))
        self.assertEqual(proc.returncode, 0, proc.stderr.decode())
        current_before = (self.root / "current").read_text()
        backup_count = len(list((self.root / "backups").iterdir()))
        calls_before = len([call for call in self.state()["calls"] if call["tool"] != "flock"])
        proc = self.deploy(self.payload(NEW_SHA, 9001))
        self.assertEqual(proc.returncode, 0, proc.stderr.decode())
        self.assertIn("stale", proc.stdout.decode())
        self.assertEqual((self.root / "current").read_text(), current_before)
        self.assertEqual(len(list((self.root / "backups").iterdir())), backup_count)
        self.assertEqual(
            len([call for call in self.state()["calls"] if call["tool"] != "flock"]),
            calls_before,
        )

    def test_invalid_protocol_changes_nothing(self):
        self.prepare()
        current_before = (self.root / "current").read_text()
        for payload in (
            self.payload(NEW_SHA, 9001, marker="WRONG"),
            self.payload(NEW_SHA, 9001, crlf=True),
        ):
            proc = self.deploy(payload)
            self.assertNotEqual(proc.returncode, 0)
            self.assertIn("Invalid or incomplete deploy request", proc.stderr.decode())
        self.assertEqual((self.root / "current").read_text(), current_before)
        self.assertEqual(self.state()["calls"], [])

    def test_missing_sha_approval_blocks_first_transition(self):
        self.prepare(approval=False)
        current_before = (self.root / "current").read_text()
        proc = self.deploy(self.payload(NEW_SHA, 9001))
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("First transition is not approved", proc.stderr.decode())
        self.assertEqual((self.root / "current").read_text(), current_before)
        self.assertEqual(
            [call for call in self.state()["calls"] if call["tool"] != "flock"],
            [],
        )
        self.assertEqual(self.state()["active_version"], OLD_SHA)

    def test_wrong_image_provenance_is_rejected_before_switch(self):
        self.prepare()
        state = self.state()
        state["images"][new_ref(NEW_SHA, "OBSERVER")]["Config"]["Labels"][
            "org.opencontainers.image.revision"
        ] = BAD_SHA
        self.write_state(state)
        current_before = (self.root / "current").read_text()
        proc = self.deploy(self.payload(NEW_SHA, 9001))
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("failed digest, platform or provenance validation", proc.stderr.decode())
        self.assertEqual((self.root / "current").read_text(), current_before)
        self.assertEqual(self.state()["active_version"], OLD_SHA)
        self.assertEqual(list((self.root / "backups").iterdir()), [])
        self.assertFalse(self.compose_up_calls(self.state()))
        self.assert_no_secrets(proc)

    def test_runtime_env_override_and_bad_mode_fail_before_docker(self):
        self.prepare()
        original = self.runtime_env.read_text()
        self.runtime_env.write_text(original + "BRAIN_VERSION=not-allowed\n")
        os.chmod(self.runtime_env, 0o600)
        proc = self.deploy(self.payload(NEW_SHA, 9001))
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("forbidden configuration override", proc.stderr.decode())
        self.assertEqual(self.state()["calls"], [])
        self.runtime_env.write_text(original)
        os.chmod(self.runtime_env, 0o644)
        proc = self.deploy(self.payload(NEW_SHA, 9001))
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("mode 0600", proc.stderr.decode())
        self.assertEqual(self.state()["calls"], [])
        self.assertEqual((self.root / "current").read_text().splitlines()[0][:6], "aaaaaa")
        self.assert_no_secrets(proc)

    def test_bootstrap_rerun_preserves_runtime_env_and_legacy_files(self):
        self.prepare()
        runtime_before = self.runtime_env.read_bytes()
        legacy_before = (self.legacy_compose.read_bytes(), self.legacy_caddy.read_bytes())
        proc = subprocess.run(
            [
                "bash",
                str(INFRA / "inplace" / "bootstrap.sh"),
                "--target",
                str(self.root),
                "--no-system",
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(self.runtime_env.read_bytes(), runtime_before)
        self.assertEqual(os.stat(self.runtime_env).st_mode & 0o777, 0o600)
        self.assertEqual(
            (self.legacy_compose.read_bytes(), self.legacy_caddy.read_bytes()), legacy_before
        )

    def test_code_update_preserves_runtime_approval_current_and_legacy(self):
        self.prepare()
        tracked = [
            self.runtime_env,
            self.root / "inplace" / "transition.approved",
            self.root / "current",
            self.legacy_env,
            self.legacy_compose,
            self.legacy_caddy,
        ]
        before = {path: path.read_bytes() for path in tracked}
        env = os.environ.copy()
        env["PATH"] = f"{self.mock_bin}:{env['PATH']}"
        env["MOCK_STATE"] = str(self.state_path)
        proc = subprocess.run(
            [
                "bash",
                str(INFRA / "inplace" / "update-bootstrap.sh"),
                "--target",
                str(self.root),
                "--no-system",
            ],
            capture_output=True,
            env=env,
            timeout=60,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr.decode())
        for path, content in before.items():
            self.assertEqual(path.read_bytes(), content, str(path))
        self.assertFalse((self.root / "inplace" / "previous").exists())
        for name in ("compose.yaml", "backup.sh", "deploy.sh", "gate.sh", "telegram_env.sh"):
            self.assertEqual(
                (self.root / "inplace" / name).read_bytes(),
                (INFRA / "inplace" / name).read_bytes(),
                name,
            )

        # A tampered installed manifest file must stop the update before bootstrap.
        compose = self.root / "inplace" / "compose.yaml"
        compose.write_bytes(compose.read_bytes() + b"\n# tampered\n")
        tampered = compose.read_bytes()
        runtime_before = self.runtime_env.read_bytes()
        proc = subprocess.run(
            [
                "bash",
                str(INFRA / "inplace" / "update-bootstrap.sh"),
                "--target",
                str(self.root),
                "--no-system",
            ],
            capture_output=True,
            env=env,
            timeout=60,
            check=False,
        )
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("Installed compose/backup files do not match bootstrap.sha256", proc.stderr.decode())
        self.assertEqual(compose.read_bytes(), tampered)
        self.assertEqual(self.runtime_env.read_bytes(), runtime_before)

    def test_server_side_main_tip_check_rejects_unknown_sha(self):
        self.prepare(main_sha="e" * 40)
        current_before = (self.root / "current").read_text()
        proc = self.deploy(self.payload(NEW_SHA, 9001))
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("not the current main tip", proc.stderr.decode())
        self.assertEqual((self.root / "current").read_text(), current_before)
        self.assertFalse(self.compose_up_calls(self.state()))

    def test_backup_rehearsal_failure_prevents_switch(self):
        self.prepare(fail_sha=NEW_SHA, fail_mode="verify")
        state = self.state()
        state["fail_rehearsal"] = True
        self.write_state(state)
        current_before = (self.root / "current").read_text()
        proc = self.deploy(self.payload(NEW_SHA, 9001))
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("Backup or restore rehearsal failed", proc.stderr.decode())
        self.assertEqual((self.root / "current").read_text(), current_before)
        self.assertEqual(list((self.root / "backups").iterdir()), [])
        self.assertFalse(self.compose_up_calls(self.state()))
        self.assertEqual(self.state()["containers"]["api"]["image"], self.state()["images"][old_ref(OLD_SHA, "API")]["Id"])
        self.assert_no_secrets(proc)

    def test_candidate_failure_rolls_back_to_legacy_day32(self):
        self.prepare(fail_sha=NEW_SHA, fail_mode="verify")
        current_before = (self.root / "current").read_text()
        proc = self.deploy(self.payload(NEW_SHA, 9001))
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("automatic rollback", proc.stderr.decode())
        self.assertIn("succeeded", proc.stderr.decode())
        self.assert_no_secrets(proc)
        state = self.state()
        self.assertEqual(state["violations"], [])
        self.assertEqual((self.root / "current").read_text(), current_before)
        self.assertEqual(state["active_version"], OLD_SHA)
        self.assertEqual(state["containers"]["api"]["image"], state["images"][old_ref(OLD_SHA, "API")]["Id"])
        self.assertEqual(state["containers"]["web"]["image"], state["images"][old_ref(OLD_SHA, "WEB")]["Id"])
        self.assertEqual(state["containers"]["caddy"]["image"], state["images"]["caddy:2.10.2-alpine"]["Id"])
        self.assertIn("bind::/etc/caddy/Caddyfile", state["containers"]["caddy"]["mounts"])
        for service in ("prometheus", "grafana", "observer"):
            self.assertNotIn(service, state["containers"])
        self.assertEqual(state["containers"]["db"]["id"], state["db"]["id"])
        self.assertTrue(list((self.root / "backups").iterdir()))

    def test_candidate_up_failure_rolls_back_to_legacy_day32(self):
        self.prepare(fail_sha=NEW_SHA, fail_mode="up")
        current_before = (self.root / "current").read_text()
        proc = self.deploy(self.payload(NEW_SHA, 9001))
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("Candidate did not start", proc.stderr.decode())
        self.assertIn("succeeded", proc.stderr.decode())
        self.assertEqual((self.root / "current").read_text(), current_before)
        state = self.state()
        self.assertEqual(state["active_version"], OLD_SHA)
        self.assertEqual(state["containers"]["api"]["image"], state["images"][old_ref(OLD_SHA, "API")]["Id"])
        self.assertEqual(state["containers"]["api"]["health"], "healthy")
        for service in ("prometheus", "grafana", "observer"):
            self.assertNotIn(service, state["containers"])
        self.assertEqual(state["violations"], [])
        self.assert_no_secrets(proc)

    def test_second_in_place_update_failure_rolls_back_to_previous_snapshot(self):
        self.prepare(next_sha=NEXT_SHA, fail_sha=NEXT_SHA, fail_mode="verify", main_sha=NEW_SHA)
        proc = self.deploy(self.payload(NEW_SHA, 9001))
        self.assertEqual(proc.returncode, 0, proc.stderr.decode())
        first_current = (self.root / "current").read_text()
        first_release = first_current.split()[3]
        previous_pointer_after_first = (self.root / "inplace" / "previous").read_text()
        state = self.state()
        state["main_sha"] = NEXT_SHA
        self.write_state(state)
        proc = self.deploy(self.payload(NEXT_SHA, 9002))
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("automatic rollback", proc.stderr.decode())
        self.assertIn("succeeded", proc.stderr.decode())
        self.assert_no_secrets(proc)
        self.assertEqual((self.root / "current").read_text(), first_current)
        self.assertEqual((self.root / "inplace" / "previous").read_text(), previous_pointer_after_first)
        state = self.state()
        self.assertEqual(state["violations"], [])
        self.assertEqual(state["active_version"], NEW_SHA)
        expected_dir = str(self.root / "releases" / first_release / "compose.yaml")
        self.assertEqual(state["containers"]["api"]["configs"], expected_dir)
        self.assertEqual(state["containers"]["api"]["image"], state["images"][new_ref(NEW_SHA, "API")]["Id"])
        for service in ("prometheus", "grafana", "observer"):
            self.assertIn(service, state["containers"])
        self.assertEqual(state["containers"]["db"]["id"], state["db"]["id"])

    def test_old_deploy_pointer_regex_rejects_new_current(self):
        self.prepare()
        proc = self.deploy(self.payload(NEW_SHA, 9001))
        self.assertEqual(proc.returncode, 0, proc.stderr.decode())
        current = (self.root / "current").read_text().strip()
        old_parser = re.compile(r"^[0-9a-f]{40} [1-9][0-9]{0,14} [0-9a-f]{40}\.[A-Za-z0-9]+$")
        self.assertIsNone(old_parser.match(current))


if __name__ == "__main__":
    unittest.main(verbosity=2)
