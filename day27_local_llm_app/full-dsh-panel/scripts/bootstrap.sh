#!/usr/bin/env bash
# Install the Day 27 profile and the local plugin into an isolated DSH_HOME.
# No network, no npm install, no model download: local source links only.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
export DSH_HOME="${DAY27_DSH_HOME:-$ROOT/.dsh-home}"
PROFILE_SRC="$ROOT/apps/dsh-profile-local-llm"
CHAT_PROFILE_SRC="$ROOT/apps/dsh-profile-local-chat"
MINIMAL_PROFILE_SRC="$ROOT/apps/dsh-profile-local-minimal"
PLUGIN="$ROOT/packages/dsh-local-llm-lab"

if ! command -v dsh >/dev/null 2>&1; then
  echo "[bootstrap] dsh не найден в PATH; установка ПО не выполняется автоматически" >&2
  exit 1
fi
if [ ! -f "$PROFILE_SRC/package.json" ] || [ ! -f "$PROFILE_SRC/cordis.patch.yml" ]; then
  echo "[bootstrap] нет исходников профиля: $PROFILE_SRC" >&2
  exit 1
fi
if [ ! -f "$CHAT_PROFILE_SRC/package.json" ] || [ ! -f "$CHAT_PROFILE_SRC/cordis.patch.yml" ]; then
  echo "[bootstrap] нет исходников chat-профиля: $CHAT_PROFILE_SRC" >&2
  exit 1
fi
if [ ! -f "$PLUGIN/package.json" ]; then
  echo "[bootstrap] нет пакета плагина: $PLUGIN" >&2
  exit 1
fi

install_profile() {
  local name="$1"
  local src="${2:-$PROFILE_SRC}"
  local target="$DSH_HOME/profiles/$name"
  mkdir -p "$target/node_modules/@ilyalivingstone"
  cp "$src/package.json" "$target/package.json"
  cp "$src/cordis.patch.yml" "$target/cordis.patch.yml"
  # Local source link: the profile resolves the bundle without a registry.
  ln -sfn "$PLUGIN" "$target/node_modules/@ilyalivingstone/dsh-local-llm-lab"
  echo "[bootstrap] profile $name -> $target"
}

# `day27-local` is the contract name (§2.2); `local-llm` is the task/UX alias.
# `day27-chat`/`local-chat` is the same local route without the tool roster.
install_profile day27-local
install_profile local-llm
install_profile day27-chat "$CHAT_PROFILE_SRC"
install_profile local-chat "$CHAT_PROFILE_SRC"
install_profile day27-minimal "$MINIMAL_PROFILE_SRC"

echo "[bootstrap] DSH_HOME=$DSH_HOME"
echo "[bootstrap] plugin=$PLUGIN"
echo "[bootstrap] next: DSH_HOME=$DSH_HOME ./scripts/dev.sh   (profile day27-local, port 3088)"
echo "[bootstrap] chat: PROFILE=day27-chat PORT=3089 ./scripts/dev.sh   (без tools)"
echo "[bootstrap] minimal: PROFILE=day27-minimal PORT=3090 ./scripts/dev.sh"
