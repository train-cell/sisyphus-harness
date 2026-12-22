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
pnpm install --frozen-lockfile ${offline[@]+"${offline[@]}"}
uv sync --locked ${offline[@]+"${offline[@]}"}
cargo fetch --locked ${offline[@]+"${offline[@]}"}
echo "setup: ready"
