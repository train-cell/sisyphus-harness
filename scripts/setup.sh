#!/usr/bin/env bash
# Install the pinned dependencies into project-local folders. Needs the network the first time;
# `--offline` uses only what is already cached.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=scripts/env.sh
source "$here/env.sh"
cd "$HARNESS_ROOT"
offline=()
[ "${1:-}" = "--offline" ] && offline=(--offline)
missing=()
for tool in cargo node pnpm uv git; do
  command -v "$tool" >/dev/null || missing+=("$tool")
done
if [ "${#missing[@]}" -gt 0 ]; then
  echo "setup: please install first: ${missing[*]}" >&2
  exit 6
fi
# A landing starts this file before it checks anything, and the packages of the project are free to change.
# A script that one of them wants to run here gets a shell that only says no, and the setup fails.
# `--ignore-scripts` would say nothing, also not about a new package from outside that wants to run one.
pnpm install --frozen-lockfile --config.script-shell="$(type -P false)" ${offline[@]+"${offline[@]}"}
uv sync --locked ${offline[@]+"${offline[@]}"}
# The programs of an app have a lock file of their own.
for manifest in Cargo.toml apps/*/Cargo.toml; do
  [ -f "$manifest" ] || continue
  cargo fetch --locked --manifest-path "$manifest" ${offline[@]+"${offline[@]}"}
done
# The kernel starts its own programs with these two and never looks into the search path of a caller.
ln -sfn "$(command -v node)" .venv/bin/node
# The commit hook, for this repository only. An unpacked archive inside another repository must not
# change the settings of that one, and a hook folder that somebody chose stays.
if [ "$(git rev-parse --show-toplevel 2>/dev/null || true)" = "$HARNESS_ROOT" ]; then
  hooks="$(git config --local --get core.hooksPath || true)"
  if [ -z "$hooks" ]; then
    git config --local core.hooksPath .githooks
  elif [ "$hooks" != .githooks ]; then
    echo "setup: core.hooksPath is $hooks, so the checks in .githooks do not run before a commit" >&2
  fi
fi
echo "setup: ready"
