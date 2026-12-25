#!/usr/bin/env bash
# Prepare an isolated work folder for one chunk: scripts/worktree.sh M1.4
set -euo pipefail
chunk="${1:?usage: scripts/worktree.sh CHUNK}"
if ! [[ "$chunk" =~ ^(M[0-9]\.[0-9]|gate-M[0-8])$ ]]; then
  echo "worktree: $chunk is not the name of a chunk or a gate" >&2
  exit 2
fi
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
main="$(dirname "$(git -C "$here" rev-parse --path-format=absolute --git-common-dir)")"
folder="$main/.worktrees/$chunk"
if [ ! -d "$folder" ]; then
  git -C "$main" worktree add -q -b "build/$chunk" "$folder" main
fi
# The log stays outside the new folder, so that a failed setup leaves nothing to commit there.
log="$main/.cache/setup-$chunk.log"
mkdir -p "$main/.cache"
bash "$folder/scripts/setup.sh" >"$log" 2>&1 || {
  tail -20 "$log" >&2
  exit 1
}
if [ ! -f "$folder/docs/trace/$chunk.md" ]; then
  (cd "$folder" && python3.12 scripts/trace.py --new "$chunk")
fi
echo "$folder"
