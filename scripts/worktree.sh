#!/usr/bin/env bash
# Prepare an isolated work folder for one chunk: scripts/worktree.sh M1.4
set -euo pipefail
chunk="${1:?usage: scripts/worktree.sh CHUNK}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
main="$(dirname "$(git -C "$here" rev-parse --path-format=absolute --git-common-dir)")"
folder="$main/.worktrees/$chunk"
if [ ! -d "$folder" ]; then
  git -C "$main" worktree add -q -b "build/$chunk" "$folder" main
fi
bash "$folder/scripts/setup.sh" --offline >"$folder/.cache-setup.log" 2>&1 || {
  tail -20 "$folder/.cache-setup.log" >&2
  exit 1
}
rm -f "$folder/.cache-setup.log"
if [ ! -f "$folder/docs/trace/$chunk.md" ]; then
  (cd "$folder" && python3.12 scripts/trace.py --new "$chunk")
fi
echo "$folder"
