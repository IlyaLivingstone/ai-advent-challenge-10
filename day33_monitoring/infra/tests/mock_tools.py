#!/usr/bin/env python3
"""Deterministic local stand-ins for docker/git/curl/flock/sleep/timeout.

Used only by infra/tests/test_inplace.py and test_telegram_env.py. They model
the existing second-brain project, a healthy legacy Day 32 stack, an isolated
in-place switch and rollback. No real Docker daemon, network, VPS, Postgres,
GitHub or Telegram API is involved.
"""
import hashlib
import json
import os
import re
import sys

STATE_PATH = os.environ.get("MOCK_STATE")


def load_state():
    if not STATE_PATH:
        raise SystemExit("MOCK_STATE is not set")
    with open(STATE_PATH, "r", encoding="utf-8") as handle:
        return json.load(handle)


def save_state(state):
    with open(STATE_PATH, "w", encoding="utf-8") as handle:
        json.dump(state, handle, sort_keys=True, indent=2)


def record(state, tool, argv):
    state.setdefault("calls", []).append({"tool": tool, "argv": argv})


def image_id_for(ref):
    return "sha256:" + hashlib.sha256(("image:" + ref).encode()).hexdigest()


def container_id_for(version, service, compose_file):
    return hashlib.sha256(f"{version}:{service}:{compose_file}".encode()).hexdigest()


def docker_image_inspect(args, state):
    fmt = None
    refs = []
    i = 0
    while i < len(args):
        arg = args[i]
        if arg == "--format":
            if i + 1 >= len(args):
                return "", 1
            fmt = args[i + 1]
            i += 2
        elif arg == "--":
            i += 1
        else:
            refs.append(arg)
            i += 1
    if len(refs) != 1 or refs[0] not in state.get("images", {}):
        return "", 1
    image = state["images"][refs[0]]
    if fmt is None:
        return json.dumps([image]) + "\n", 0
    if fmt == "{{.Id}}":
        return image["Id"] + "\n", 0
    if fmt == "{{.Os}}/{{.Architecture}}":
        return f"{image['Os']}/{image['Architecture']}\n", 0
    return "", 1


def find_container(state, ident):
    containers = state.get("containers", {})
    for container in containers.values():
        if container["id"] == ident or container["id"].startswith(ident) or ident.startswith(container["id"]):
            return container
    return None


def container_full(container):
    mounts = "".join(m + " " for m in container.get("mounts", []))
    return "|".join(
        [
            container["id"],
            container["image"],
            container.get("status", "running"),
            container.get("health", ""),
            container.get("project", "second-brain"),
            container["service"],
            container.get("workdir", ""),
            container.get("configs", ""),
            mounts,
        ]
    ) + "\n"


def container_mount_names(container):
    mounts = []
    for item in container.get("mounts", []):
        parts = item.split(":", 2)
        if len(parts) == 3:
            mounts.append(f"{parts[1]}:{parts[2]} ")
    return "".join(mounts)


def container_mount_objects(container):
    bind_sources = {
        "/models": "/opt/second-brain/models",
        "/etc/caddy/Caddyfile": "/opt/second-brain/bootstrap/infra/Caddyfile",
    }
    mounts = []
    for item in container.get("mounts", []):
        parts = item.split(":", 2)
        if len(parts) != 3:
            continue
        typ, name, destination = parts
        if typ == "bind":
            mounts.append(
                {
                    "Type": "bind",
                    "Source": bind_sources.get(destination, "/host" + destination),
                    "Destination": destination,
                    "Mode": "ro",
                    "RW": False,
                }
            )
        elif typ == "volume":
            mounts.append(
                {
                    "Type": "volume",
                    "Name": name,
                    "Source": "/var/lib/docker/volumes/" + name + "/_data",
                    "Destination": destination,
                    "Driver": "local",
                }
            )
    return mounts


def docker_inspect(args, state):
    fmt = None
    refs = []
    i = 0
    while i < len(args):
        arg = args[i]
        if arg == "--format":
            if i + 1 >= len(args):
                return "", 1
            fmt = args[i + 1]
            i += 2
        elif arg == "--":
            i += 1
        else:
            refs.append(arg)
            i += 1
    if len(refs) != 1:
        return "", 1
    container = find_container(state, refs[0])
    if container is None:
        return "", 1
    if fmt == "{{json .Mounts}}":
        return json.dumps(container_mount_objects(container)) + "\n", 0
    if fmt is None or "com.docker.compose.project" in fmt:
        if "{{.Image}}" in fmt:
            if "com.docker.compose.project.config_files" in fmt:
                return "|".join(
                    [
                        container["id"],
                        container["image"],
                        container.get("status", "running"),
                        container.get("health", ""),
                        container.get("project", "second-brain"),
                        container["service"],
                        container.get("workdir", ""),
                        container.get("configs", ""),
                    ]
                ) + "\n", 0
            return "|".join(
                [
                    container["id"],
                    container["image"],
                    container.get("status", "running"),
                    container.get("health", ""),
                    container.get("project", "second-brain"),
                    container["service"],
                ]
            ) + "\n", 0
        if "com.docker.compose.project" in fmt and "{{.Image}}" not in fmt:
            return "|".join(
                [
                    container["id"],
                    container.get("status", "running"),
                    container.get("health", ""),
                    container.get("project", "second-brain"),
                    container["service"],
                    container.get("mounts", []) and " ".join(container.get("mounts", [])) + " ",
                ]
            ) + "\n", 0
        return container_full(container), 0
    if fmt == "{{.Id}}|{{.Image}}":
        return f"{container['id']}|{container['image']}\n", 0
    if fmt == "{{.Image}}":
        return container["image"] + "\n", 0
    if fmt == "{{.Id}}":
        return container["id"] + "\n", 0
    return "", 1


def parse_env_file(path):
    values = {}
    try:
        data = open(path, "r", encoding="utf-8").read().splitlines()
    except OSError:
        return values
    for line in data:
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip()
    return values


def mounts_for_service(service, compose_file):
    if service == "api":
        return ["bind::/models"]
    if service == "db":
        return ["volume:second-brain_db_data:/var/lib/postgresql/data"]
    if service == "caddy":
        mounts = ["volume:second-brain_caddy_data:/data", "volume:second-brain_caddy_config:/config"]
        if "/bootstrap/" in compose_file:
            mounts.insert(0, "bind::/etc/caddy/Caddyfile")
        return mounts
    if service == "prometheus":
        return ["volume:second-brain_prometheus_data:/prometheus"]
    if service == "grafana":
        return ["volume:second-brain_grafana_data:/var/lib/grafana"]
    if service == "observer":
        return ["volume:second-brain_observer_data:/state"]
    return []


def compose_image_ref(service, env_values, state):
    mapping = {
        "api": "API_IMAGE",
        "web": "WEB_IMAGE",
        "caddy": "CADDY_IMAGE",
        "prometheus": "PROMETHEUS_IMAGE",
        "grafana": "GRAFANA_IMAGE",
        "observer": "OBSERVER_IMAGE",
    }
    if service == "caddy" and not env_values.get("CADDY_IMAGE"):
        return state.get("legacy_caddy_ref")
    return env_values.get(mapping[service])


def compose_up(state, services, compose_file, workdir, env_values):
    if "db" in services:
        state.setdefault("violations", []).append("compose up included db")
        return "", 1
    version = env_values.get("BRAIN_VERSION", "")
    fail_sha = state.get("fail_sha")
    fail_mode = state.get("fail_mode")
    failing = version == fail_sha
    if failing and fail_mode == "up":
        # Model a partially started candidate: api was touched, then Compose failed.
        ref = compose_image_ref("api", env_values, state)
        if ref not in state.get("images", {}):
            return "", 1
        state.setdefault("containers", {})["api"] = {
            "id": container_id_for(version, "api", compose_file),
            "image": state["images"][ref]["Id"],
            "status": "running",
            "health": "starting",
            "project": "second-brain",
            "service": "api",
            "workdir": workdir,
            "configs": compose_file,
            "mounts": mounts_for_service("api", compose_file),
        }
        return "", 1
    for service in services:
        if service == "db":
            continue
        ref = compose_image_ref(service, env_values, state)
        if not ref or ref not in state.get("images", {}):
            return "", 1
        health = "" if service == "observer" else "healthy"
        state.setdefault("containers", {})[service] = {
            "id": container_id_for(version, service, compose_file),
            "image": state["images"][ref]["Id"],
            "status": "running",
            "health": health,
            "project": "second-brain",
            "service": service,
            "workdir": workdir,
            "configs": compose_file,
            "mounts": mounts_for_service(service, compose_file),
        }
    if failing and fail_mode == "verify":
        state["active_version"] = "0" * 40
    else:
        state["active_version"] = version
    return "", 0


def docker_compose(args, state):
    project = None
    pdir = None
    files = []
    env_files = []
    i = 0
    while i < len(args):
        arg = args[i]
        if arg in ("-p", "--project-name"):
            project = args[i + 1]
            i += 2
        elif arg == "--project-directory":
            pdir = args[i + 1]
            i += 2
        elif arg in ("-f", "--file"):
            files.append(args[i + 1])
            i += 2
        elif arg == "--env-file":
            env_files.append(args[i + 1])
            i += 2
        else:
            break
    if project != "second-brain" or not files:
        return "", 1
    sub = args[i:]
    if not sub:
        return "", 1
    command = sub[0]
    rest = sub[1:]
    compose_file = files[-1]
    env_values = parse_env_file(env_files[-1]) if env_files else {}
    if command == "config":
        if "--quiet" not in rest:
            return "", 1
        if not os.path.isfile(compose_file):
            return "", 1
        for path in env_files:
            if not os.path.isfile(path):
                return "", 1
        return "", 0
    if command == "ps":
        running_only = False
        positional = []
        j = 0
        while j < len(rest):
            arg = rest[j]
            if arg == "--status":
                running_only = rest[j + 1] == "running"
                j += 2
            elif arg.startswith("-"):
                j += 1
            else:
                positional.append(arg)
                j += 1
        service = positional[-1] if positional else None
        container = state.get("containers", {}).get(service)
        if not container:
            return "", 0
        if running_only and container.get("status") != "running":
            return "", 0
        return container["id"] + "\n", 0
    if command == "port":
        if not rest or rest[0] != "grafana":
            return "", 1
        if state.get("containers", {}).get("grafana"):
            return "127.0.0.1:3033\n", 0
        return "", 1
    if command == "up":
        value_options = {"--pull", "--wait-timeout", "--scale", "-t", "--timeout"}
        services = []
        j = 0
        while j < len(rest):
            arg = rest[j]
            if arg in value_options:
                j += 2
            elif arg.startswith("-"):
                j += 1
            else:
                services.append(arg)
                j += 1
        return compose_up(state, services, compose_file, pdir or "", env_values)
    if command == "rm":
        services = [arg for arg in rest if not arg.startswith("-")]
        for service in services:
            state.get("containers", {}).pop(service, None)
        return "", 0
    if command == "exec":
        positional = []
        j = 0
        while j < len(rest):
            if rest[j].startswith("-"):
                j += 1
            else:
                positional.append(rest[j])
                j += 1
        if not positional:
            return "", 1
        service = positional[0]
        container = state.get("containers", {}).get(service)
        if not container or container.get("status") != "running":
            return "", 1
        if service == "prometheus":
            return json.dumps(
                {
                    "status": "success",
                    "data": {
                        "activeTargets": [
                            {"labels": {"job": "second-brain"}, "health": "up"}
                        ]
                    },
                }
            ) + "\n", 0
        return "", 0
    if command in ("down", "stop", "kill"):
        state.setdefault("violations", []).append("compose " + command)
        return "", 1
    state.setdefault("violations", []).append("unexpected compose command " + command)
    return "", 1


def docker_exec(args, state):
    flags = []
    i = 0
    while i < len(args) and args[i].startswith("-"):
        flags.append(args[i])
        i += 1
    if i + 1 >= len(args):
        return "", 1
    container = args[i]
    rest = args[i + 1:]
    if container not in (state.get("db", {}).get("id"), state.get("db", {}).get("short_id")):
        return "", 1
    if not rest:
        return "", 1
    if rest[0] == "pg_restore" and "--list" in rest:
        sys.stdin.buffer.read()
        return "", 0
    if rest[0] in ("createdb", "dropdb"):
        return "", 0
    if rest[0] in ("sh", "bash"):
        script = rest[2] if len(rest) > 2 else ""
        if "pg_dump" in script:
            return "PGDMP-mock-dump\n", 0
        if "pg_restore --exit-on-error" in script:
            sys.stdin.buffer.read()
            return "", 0
        if "createdb" in script or "dropdb" in script:
            return "", 0
        if "psql" in script:
            dbname = rest[4] if len(rest) > 4 and rest[3] == "_" else "second_brain"
            if "flyway_schema_history" in script:
                if state.get("fail_rehearsal") and "restorecheck" in dbname:
                    return "7\n", 0
                return "5\n", 0
            if state.get("fail_rehearsal") and "restorecheck" in dbname:
                return "1\n", 0
            return "7\n", 0
    return "", 1


def docker_handler(args, state):
    if not args:
        return "", 1
    # Global Docker CLI options used by the deployment: --config DIR.
    i = 0
    while i < len(args) and args[i].startswith("-"):
        if args[i] in ("--config", "-H", "--host", "--context", "--log-level"):
            i += 2
        else:
            i += 1
    if i >= len(args):
        return "", 1
    command = args[i]
    rest = args[i + 1:]
    if command == "pull":
        ref = rest[-1] if rest else ""
        if ref not in state.get("images", {}):
            return "", 1
        return "", 0
    if command == "image" and rest[:1] == ["inspect"]:
        return docker_image_inspect(rest[1:], state)
    if command == "inspect":
        return docker_inspect(rest, state)
    if command == "ps":
        # Used only to locate the single existing db container.
        if any("com.docker.compose.service=db" in arg for arg in args):
            return state["db"]["short_id"] + "\n", 0
        return "", 0
    if command == "compose":
        return docker_compose(rest, state)
    if command == "exec":
        return docker_exec(rest, state)
    return "", 1


def curl_handler(args, state):
    if "--config" in args:
        key = args[args.index("--config") + 1] if args.index("--config") + 1 < len(args) else None
        if key == "-":
            data = sys.stdin.read()
            match = re.search(r'url = "([^"]*)"', data)
            if not match:
                return "", 1
            method = match.group(1).rsplit("/", 1)[-1]
            state.setdefault("telegram_requests", []).append(method)
            responses = state.get("telegram_responses", {})
            response = responses.get(method, {"ok": False})
            if response == "TRANSPORT":
                return "", 1
            if isinstance(response, str):
                return response, 0
            return json.dumps(response) + "\n", 0
    if not args:
        return "", 1
    url = args[-1]
    state.setdefault("curls", []).append(url)
    if "--write-out" in args:
        lowered = url.lower()
        if "nternal" in lowered or "actuator" in lowered or "/metrics" in lowered:
            return "404", 0
        if "127.0.0.1" in url:
            return "401", 0
        return "200", 0
    version = state.get("active_version", "")
    if url.endswith("/api/v1/health") or url.endswith("/api/v1/version"):
        return json.dumps({"status": "UP", "version": version}) + "\n", 0
    if url.endswith("/release.txt"):
        return version + "\n", 0
    return "", 1


def git_handler(args, state):
    if args[:1] == ["ls-remote"]:
        sha = state.get("main_sha")
        if not sha:
            return "", 128
        return f"{sha}\trefs/heads/main\n", 0
    return "", 0


def main():
    tool = os.path.basename(sys.argv[0])
    args = sys.argv[1:]
    if tool == "timeout":
        if len(args) < 2:
            sys.exit(2)
        args = args[1:]
        if not args:
            sys.exit(2)
        tool = os.path.basename(args[0])
        args = args[1:]
    state = load_state()
    recorded = [tool] + args
    record(state, tool, recorded)
    if tool == "docker":
        out, code = docker_handler(args, state)
    elif tool == "curl":
        out, code = curl_handler(args, state)
    elif tool == "git":
        out, code = git_handler(args, state)
    elif tool in ("flock", "sleep"):
        out, code = "", 0
    else:
        out, code = "", 1
    save_state(state)
    if out:
        sys.stdout.write(out)
    sys.exit(code)


if __name__ == "__main__":
    main()
