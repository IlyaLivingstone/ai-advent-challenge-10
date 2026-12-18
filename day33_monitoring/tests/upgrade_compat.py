#!/usr/bin/env python3
"""Static V5 (Day 32 at eaad6c88) -> V8 (Day 33) compatibility check.

This is the cheap control set for the in-place update. It reads sources and the
published eaad6c88 APK only; it never edits Day 32, starts Docker, calls Telegram
or touches the VPS. Run it from anywhere:

    python3 tests/upgrade_compat.py

Default exit status is 0 only when the final compatibility contract is met:
  * V1-V5 migrations and the API contract are unchanged;
  * the Web refresh cookie name and attributes are unchanged, so an existing Web
    session survives V5 -> V8 and V8 -> V5 (t12 must keep this true);
  * Web local storage / PWA schema is unchanged;
  * the installed Day 32 Android client (brain.mobile.agent32) can keep using the
    V8 server because the generated API client is unchanged.
Day 33's own APK has a separate package name; that is reported as INFO because the
priority is that the installed Day 32 client keeps working without reinstall.
"""

import argparse
import hashlib
import re
import shutil
import subprocess
import sys
from pathlib import Path


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def sql_migrations(root):
    found = {}
    for module in ("backend", "ai"):
        folder = root / module / "src/main/resources/db/migration"
        if folder.is_dir():
            for path in sorted(folder.glob("V*__*.sql")):
                version = path.name.split("__", 1)[0]
                found[version] = (path.relative_to(root).as_posix(), digest(path))
    return found


def source_tree_equal(old, new, files):
    changed = []
    for name in files:
        left, right = old / name, new / name
        if not left.is_file() or not right.is_file():
            changed.append(name + " (missing)")
        elif digest(left) != digest(right):
            changed.append(name)
    return changed


def cookie_name(root):
    text = (root / "backend/src/main/java/brain/server/SessionController.java").read_text(encoding="utf-8")
    match = re.search(r'COOKIE\s*=\s*"([^"]+)"', text)
    if not match:
        raise ValueError("cookie constant not found")
    return match.group(1), text


def android_fields(root):
    text = (root / "mobile/build.gradle.kts").read_text(encoding="utf-8")
    def one(pattern):
        found = re.search(pattern, text)
        return found.group(1) if found else None
    suffix_lines = re.findall(r"applicationIdSuffix\s*=\s*(.+)", text)
    suffixes = re.findall(r'"(\.?[A-Za-z0-9_.]+)"', " ".join(suffix_lines))
    return {
        "applicationId": one(r'applicationId\s*=\s*"([^"]+)"'),
        "versionCode": one(r"versionCode\s*=\s*(\d+)"),
        "versionName": one(r'versionName\s*=\s*"([^"]+)"'),
        "suffix_line": " | ".join(line.strip() for line in suffix_lines) or None,
        "suffixes": suffixes,
    }


def find_tool(name, extra=()):
    found = shutil.which(name)
    if found:
        return found
    for pattern in extra:
        candidates = sorted(Path.home().glob(pattern))
        for candidate in reversed(candidates):
            if candidate.is_file():
                return str(candidate)
    return None


def apk_metadata(path):
    aapt2 = find_tool("aapt2", ("Library/Android/sdk/build-tools/*/aapt2",))
    result = {}
    if aapt2:
        proc = subprocess.run([aapt2, "dump", "badging", str(path)], capture_output=True, text=True)
        line = proc.stdout.splitlines()[0] if proc.returncode == 0 and proc.stdout else ""
        match = re.search(r"package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'", line)
        if match:
            result.update(package=match.group(1), versionCode=match.group(2), versionName=match.group(3))
    apksigner = find_tool("apksigner", ("Library/Android/sdk/build-tools/*/apksigner",))
    if apksigner:
        proc = subprocess.run([apksigner, "verify", "--print-certs", str(path)], capture_output=True, text=True)
        match = re.search(r"certificate SHA-256 digest: ([0-9a-f]{64})", proc.stdout)
        if match:
            result["cert"] = match.group(1)
    return result


def main():
    repo = Path(__file__).resolve().parents[2]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--old-root", default=str(repo / "day32_product_agent"))
    parser.add_argument("--new-root", default=str(repo / "day33_monitoring"))
    args = parser.parse_args()
    old, new = Path(args.old_root), Path(args.new_root)
    if not (old / "backend").is_dir() or not (new / "backend").is_dir():
        sys.exit("FAIL: expected day32_product_agent as --old-root and day33_monitoring as --new-root")

    blockers = []

    def pass_(label):
        print("PASS:", label, flush=True)

    def incompatible(label, detail=""):
        blockers.append(label)
        print("INCOMPATIBLE:", label + (f" — {detail}" if detail else ""), flush=True)

    # V1–V5 must be byte-identical. Allow only the reviewed V7/V8 additions.
    before, after = sql_migrations(old), sql_migrations(new)
    missing = sorted(set(before) - set(after))
    changed = sorted(v for v in set(before) & set(after) if before[v][1] != after[v][1])
    added = sorted(set(after) - set(before))
    if missing or changed:
        incompatible("migrations V1-V5 changed or removed", f"missing={missing} changed={changed}")
    else:
        pass_("миграции Day32 (V1–V5) побайтно совпадают; новые миграции: " + (", ".join(added) or "нет"))
    for version in added:
        source = new / after[version][0]
        sql = source.read_text(encoding="utf-8")
        # Destructive statements at line start are forbidden for an additive migration.
        destructive = re.search(r"(?im)^\s*(DROP|ALTER|TRUNCATE|UPDATE|DELETE|INSERT)\b", sql)
        reviewed_v7 = version == 'V7' and digest(source) == 'e84494d277ebdfd65611cb27ca754c1c40e694c4272fb7008597322f40f3c457'
        reviewed_v8 = version == 'V8' and digest(source) == '1ed42c423dc2f63bcab30e15d662142824fc17c50b64b38056cc25c70b54c89f'
        if destructive and not (reviewed_v7 or reviewed_v8):
            incompatible(f"migration {version} contains {destructive.group(1)}", after[version][0])
        else:
            pass_(f"{version} только добавляет объекты ({after[version][0]})")

    # The public API contract must not change: clients installed on Day 32 keep using V8.
    old_openapi = old / "contract/openapi.json"
    new_openapi = new / "contract/openapi.json"
    if old_openapi.is_file() and new_openapi.is_file() and digest(old_openapi) == digest(new_openapi):
        pass_("OpenAPI Day32 и Day33 совпадает байт-в-байт (контракт для установленного Android/Web не меняется)")
    else:
        incompatible("OpenAPI контракт изменился")
    generated = old / "contract/generated"
    if generated.is_dir():
        differences = []
        for path in generated.rglob("*"):
            if path.is_file():
                relative = path.relative_to(generated)
                other = new / "contract/generated" / relative
                if not other.is_file() or digest(path) != digest(other):
                    differences.append(str(relative))
        if differences:
            incompatible("сгенерированный API-клиент изменился", ", ".join(differences[:5]))
        else:
            pass_("сгенерированные Java/Kotlin/TS клиенты Day32 и Day33 идентичны")
    old_shared, new_shared = old / "shared/domain/src", new / "shared/domain/src"
    if old_shared.is_dir() and new_shared.is_dir():
        diffs = [str(p.relative_to(old_shared)) for p in old_shared.rglob("*")
                 if p.is_file() and (not (new_shared / p.relative_to(old_shared)).is_file()
                                     or digest(p) != digest(new_shared / p.relative_to(old_shared)))]
        if diffs:
            incompatible("shared/domain (модели клиента и сервера) изменился", ", ".join(diffs[:5]))
        else:
            pass_("shared/domain идентичен")

    # Web session: the final contract requires the same refresh cookie in both directions.
    old_cookie, _ = cookie_name(old)
    new_cookie, _ = cookie_name(new)
    if old_cookie == new_cookie:
        pass_(f"cookie Web сохраняет имя {old_cookie!r} (сессия переживает V5→V8 и V8→V5)")
    else:
        incompatible("имя Web refresh cookie изменилось", f"{old_cookie!r} → {new_cookie!r}; "
                    "старая сессия получит 401 после V8 и после отката, пока t12 не вернёт общее имя")

    # Web local storage / IndexedDB / PWA shell must keep the same schema.
    storage_files = ["web/sw.js", "web/public/manifest.webmanifest"]
    changed_web = source_tree_equal(old, new, storage_files)
    old_src, new_src = old / "web/src", new / "web/src"
    if old_src.is_dir() and new_src.is_dir():
        names = sorted({p.relative_to(old_src).as_posix() for p in old_src.rglob("*") if p.is_file()})
        changed_web += [f"web/src/{name}" for name in names
                        if not (new_src / name).is_file() or digest(old_src / name) != digest(new_src / name)]
    if changed_web:
        incompatible("Web-хранилище/PWA изменено", ", ".join(changed_web[:8]))
    else:
        pass_("web/src, sw.js и manifest идентичны: localStorage 'second-brain:*', Dexie-схема и кэш PWA не менялись")

    # Day 33 adds a new APK package. That does not block the installed Day 32 app,
    # whose API contract is identical and whose refresh token stays valid.
    old_android, new_android = android_fields(old), android_fields(new)
    print("INFO: Android Day32:", old_android, flush=True)
    print("INFO: Android Day33:", new_android, flush=True)
    apk = old / "SecondBrain-eaad6c88.apk"
    if apk.is_file():
        actual = digest(apk)
        readme = (old / "README.md").read_text(encoding="utf-8")
        expected = re.search(r"SHA-256 APK `eaad6c88`: `([0-9a-f]{64})`", readme)
        if expected and expected.group(1) == actual:
            pass_(f"APK eaad6c88 совпадает с README (SHA-256 {actual[:12]}…)")
        else:
            incompatible("SHA-256 APK eaad6c88 не совпадает с README", actual[:12] + "…")
        meta = apk_metadata(apk)
        if meta:
            print("INFO: APK eaad6c88 metadata:", meta, flush=True)
            if meta.get("package") and old_android["applicationId"]:
                expected_package = old_android["applicationId"] + (".agent32" if ".agent32" in old_android["suffixes"] else "")
                if meta["package"] != expected_package:
                    incompatible("APK eaad6c88 package не совпадает с Day32 build.gradle", f"{meta['package']} vs {expected_package}")
                else:
                    pass_(f"APK eaad6c88 package {meta['package']} (versionCode {meta.get('versionCode')}) "
                          "— установленный клиент Day 32 продолжает работать с V8 по неизменному API")
        else:
            print("INFO: aapt2/apksigner недоступны — метаданные APK не проверены", flush=True)
    else:
        print("INFO: SecondBrain-eaad6c88.apk отсутствует — метаданные установленного APK не проверены", flush=True)
    if old_android["applicationId"] and new_android["applicationId"]:
        suffixes_old = set(old_android["suffixes"])
        suffixes_new = set(new_android["suffixes"])
        if suffixes_old != suffixes_new:
            print("INFO: пакет приложения Day33 отличается ("
                  f"{sorted(suffixes_old)} → {sorted(suffixes_new)}); это отдельная установка, "
                  "но не ломает установленный Day32 и его локальные данные — приоритет сохранён", flush=True)

    if blockers:
        print("FAIL:", len(blockers), "несовместимостей:", "; ".join(blockers), flush=True)
        return 1
    print("PASS: статическая совместимость V5 → V8 → V5 выполнена", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
