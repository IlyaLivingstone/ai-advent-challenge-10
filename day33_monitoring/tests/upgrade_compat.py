#!/usr/bin/env python3
"""Static V5 (Day 32 at eaad6c88) -> V14 (Day 33) compatibility check.

This is the cheap control set for the in-place update. It reads sources and the
published eaad6c88 APK only; it never edits Day 32, starts Docker, calls Telegram
or touches the VPS. Run it from anywhere:

    python3 tests/upgrade_compat.py

Default exit status is 0 only when the final compatibility contract is met:
  * V1-V5 migrations are unchanged; the API adds only optional group fields;
  * the Web refresh cookie name and attributes are unchanged, so an existing Web
    session survives V5 -> V14 and V14 -> V5 (t12 must keep this true);
  * Web local storage / PWA schema is unchanged;
  * the installed Day 32 Android client (brain.mobile.agent32) can keep using the
    V14 server because existing request/response fields remain compatible.
Day 33's own APK has a separate package name; that is reported as INFO because the
priority is that the installed Day 32 client keeps working without reinstall.
"""

import argparse
import hashlib
import json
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


def compatible_api(old, new):
    """Remove only the reviewed optional fields and compare the entire remaining contract."""
    before = json.loads((old / 'contract/openapi.json').read_text(encoding='utf-8'))
    after = json.loads((new / 'contract/openapi.json').read_text(encoding='utf-8'))
    schemas = after['components']['schemas']
    proposal = before['components']['schemas']['AgentProposal']['properties']
    if schemas.pop('AgentChange', None) != {
        'type': 'object', 'required': ['action', 'taskId', 'after'],
        'properties': {key: proposal[key] for key in ('action', 'taskId', 'after', 'before')},
    }:
        return False
    if schemas['AgentAction']['enum'].pop() != 'CREATE_NOTE':
        return False
    if schemas['AgentProposal'].pop('required') != ['id', 'action', 'expiresAt']:
        return False
    schemas['AgentProposal'].pop('description')
    schemas['AgentProposal']['required'] = before['components']['schemas']['AgentProposal']['required']
    for model, field, target in (('AgentProposal', 'note', 'AgentNoteDraft'),
                                 ('AgentDecisionRequest', 'noteEdit', 'AgentNoteEdit'),
                                 ('AgentReply', 'note', 'Note')):
        if schemas[model]['properties'].pop(field) != {'$ref': '#/components/schemas/' + target}:
            return False
    for model in ('AgentNoteDraft', 'AgentNoteEdit'):
        if set(schemas[model]['required']) != set(schemas.pop(model)['properties']):
            return False
    for model, field, items, constraints in (
        ('AgentProposal', 'changes', {'$ref': '#/components/schemas/AgentChange'}, {'maxItems': 10}),
        ('AgentDecisionRequest', 'selectedTaskIds', {'type': 'string', 'format': 'uuid'},
         {'maxItems': 10, 'uniqueItems': True}),
        ('AgentReply', 'tasks', {'$ref': '#/components/schemas/UserTask'}, {'maxItems': 10}),
    ):
        properties = schemas[model]['properties']
        if list(properties)[-1:] != [field]:
            return False
        addition = properties.pop(field)
        addition.pop('description', None)
        if addition != {'type': 'array', 'nullable': True, 'items': items, **constraints}:
            return False
    return before == after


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

    # V1–V5 must be byte-identical. Allow only the reviewed V7–V14 additions.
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
        reviewed_v9 = version == 'V9' and digest(source) == 'a8238fc50d8723b4ffea6d8cbab7201065b9919bc78399a9e56e9414ae2aa49a'
        reviewed_v10 = version == 'V10' and digest(source) == '22aeb42bda66397aa5a9b755dc83e9b53cc4db35b5931dbe940243513a353f2c'
        reviewed_v11 = version == 'V11' and digest(source) == '95b0ea9d97a851685fd1094c7747c7cb17bc2b50f969ee652c5799b66e16f7f2'
        # V13 replaces derived vectors only. API rollback here is model-free, not a downgrade to E5.
        reviewed_v13 = version == 'V13' and digest(source) == '52cb1683871abf725b20e63070e5aa8dcbd389fa2e5b836407bdbbfaeab168ba'
        # V14 adds an empty-by-default array and clears it on legacy writes.
        reviewed_v14 = version == 'V14' and digest(source) == '0bcbce6f74e4fe61762624236a9b318defb3b083862fe7dfe2a70d371df03860'
        if destructive and not (reviewed_v7 or reviewed_v8 or reviewed_v9 or reviewed_v10 or reviewed_v11 or reviewed_v13 or reviewed_v14):
            incompatible(f"migration {version} contains {destructive.group(1)}", after[version][0])
        else:
            pass_(f"{version} совместима с прежними данными ({after[version][0]})")

    # Existing paths, required fields and schemas stay intact, including for the installed APK.
    old_openapi = old / "contract/openapi.json"
    new_openapi = new / "contract/openapi.json"
    if old_openapi.is_file() and new_openapi.is_file() and compatible_api(old, new):
        pass_("API Day32 сохранён для прежних операций; для CREATE_NOTE нужен обновлённый клиент")
    else:
        incompatible("OpenAPI контракт изменился")
    # Pin the reviewed client delta, including legacy Java constructors and Kotlin defaults.
    def generated_files(root):
        base = root / 'contract/generated'
        return {p.relative_to(base).as_posix(): digest(p) for p in base.rglob('*') if p.is_file()}

    expected = generated_files(old)
    expected.update({
        'java/brain/api/AgentAction.java': '5081dbcb18087da812d2fb5f2d595ce9fc38fb061b3d65e9410d471ba7f00a0c',
        'java/brain/api/AgentChange.java': '44ab7400979e7c9283ad5fc551b1ed988d1d8aa7559767c0760e54751555873b',
        'java/brain/api/AgentDecisionRequest.java': 'ced2709b59c3b71c481c0dcbe75b9a61b4e1b05f6c320a4177679428374c58da',
        'java/brain/api/AgentNoteDraft.java': '9eaa51020eaac4b8257ce14cc2a3e5bfecf2b034286254819e7d300184cdb1c1',
        'java/brain/api/AgentNoteEdit.java': '896112af5f9e36f93b62a1945d5fdf31669ddbf41ccfd213b3c8cafd03d2ae01',
        'java/brain/api/AgentProposal.java': 'a53a68af7e01a2362833bfb37dbb74770a527413dd1a88a14fa6d1039f91a814',
        'java/brain/api/AgentReply.java': '8424205f1763d152871b15fd6cbdef3277c80268dd97ed46022217725e550a98',
        'kotlin/brain/client/BrainApi.kt': '2abd3766555fa160150d0292f97af8a533f55152e3d3ec5cd44813ca9da69e6e',
        'ts/api.ts': 'e78b30e8a84fac2ff36102de6be8a1a7d1300578d48b6d6dbdc8dfa57bbe2abd',
    })
    actual = generated_files(new)
    differences = sorted(p for p in expected.keys() | actual.keys() if expected.get(p) != actual.get(p))
    if differences:
        incompatible("неожиданные изменения API-клиента", ", ".join(differences[:5]))
    else:
        pass_("генерация Java/Kotlin/TS: только проверенные изменения групповых операций")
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
        pass_(f"cookie Web сохраняет имя {old_cookie!r} (сессия переживает V5→V14 и V14→V5)")
    else:
        incompatible("имя Web refresh cookie изменилось", f"{old_cookie!r} → {new_cookie!r}; "
                    "старая сессия получит 401 после V14 и после отката, пока t12 не вернёт общее имя")

    # Web local storage / IndexedDB / PWA shell must keep the same schema.
    storage_files = ["web/sw.js", "web/public/manifest.webmanifest"]
    changed_web = source_tree_equal(old, new, storage_files)
    old_src, new_src = old / "web/src", new / "web/src"
    reviewed_ui = {
        'api.ts': '9999d332aba29330aa60f93f6270424052d8c56e156c0c445fe37ec709b52e50',
        'search.tsx': '429ae141c967666835c787c6ddddfa89f6c8db4e887de1055726a925309729a4',
        'chat.tsx': '042ecf65c8f0b59e23f364a6fc6a7c1dcd5217cfb67601e9c441ae547d06346e',
        'main.tsx': '8a2f1247cd8fa52dd54adf6d43233e23d9e215e7db16cd06dc1be857ca05d0db',
        'data.ts': '26c505ba3276a15a69a8854d216cd141225102b0ffadfce8a2a8995b25bcae44',
        'library.tsx': '6fdaeee194b1283522e11ffbf34e3e3ed4c57016937c1330d055d9a0f261b5d4',
        'icons.tsx': 'de3eccef5143cc40bb46b86349a49504e2df994268af7e050e808f705d9e03cd',
        'agent.css': 'a8b19c26c352dbc671aff32d1b1eeb1001935c5815125365280fe5e4a10ba9b9',
        'styles.css': '61b780ab4339cf013c4c0581d70b9ceb95d2bd9f9897747cd2ed98595d43cb37',
        'tasks.css': '1560da067105d8dea3d4936993d042388b5f10e776f7bb365261fcf78169006d',
        'tasks.tsx': '795c1d762627f1cb59788ca1b23f359d06fb3ef58da46a4e56b83dca10630fa7',
    }
    if old_src.is_dir() and new_src.is_dir():
        names = sorted({p.relative_to(old_src).as_posix() for p in old_src.rglob("*") if p.is_file()} | reviewed_ui.keys())
        changed_web += [f"web/src/{name}" for name in names
                        if not (new_src / name).is_file() or digest(new_src / name) != (reviewed_ui.get(name) or digest(old_src / name))]
    else:
        changed_web.append('web/src')
    if changed_web:
        incompatible("Web-хранилище/PWA изменено", ", ".join(changed_web[:8]))
    else:
        pass_("Проверенные изменения поиска, чата и очистки пустых черновиков; схема Dexie, sw.js и manifest прежние")

    # Day 33 adds a new APK package. That does not block the installed Day 32 app,
    # whose existing API fields and refresh token stay valid.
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
                          "— установленный клиент Day 32 продолжает работать с V14 по совместимому API")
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
    print("PASS: статическая совместимость V5 → V14 → V5 выполнена", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
