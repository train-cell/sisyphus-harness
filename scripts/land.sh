#!/usr/bin/env bash
# Merge one reviewed chunk (plan §19.2 step 5): scripts/land.sh M1.4 "short claim"
# The merge is built and fully checked in its own work folder; main moves only when that passed.
set -euo pipefail
chunk="${1:?usage: scripts/land.sh CHUNK [CLAIM]}"
claim="${2:-}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
main="$(dirname "$(git -C "$here" rev-parse --path-format=absolute --git-common-dir)")"
stage="$main/.worktrees/_merge"
branch="build/$chunk"
trailer="${HARNESS_COMMIT_TRAILER:-}"

if [ -n "$(git -C "$main" status --porcelain)" ]; then
  echo "land: main has uncommitted changes" >&2
  exit 1
fi
if [ -d "$main/.worktrees/$chunk" ] && [ -n "$(git -C "$main/.worktrees/$chunk" status --porcelain)" ]; then
  echo "land: $branch has uncommitted changes" >&2
  exit 1
fi
[ -d "$stage" ] || git -C "$main" worktree add -q --detach "$stage" main
git -C "$stage" checkout -q --detach main
git -C "$stage" reset -q --hard main
if ! git -C "$stage" merge -q --no-ff "$branch" -m "$chunk: merge reviewed work${claim:+ ($claim)}

$trailer"; then
  git -C "$stage" merge --abort
  echo "land: $branch conflicts with main; merge main into the branch first" >&2
  exit 1
fi
merge="$(git -C "$stage" rev-parse --short=12 HEAD)"
bash "$stage/scripts/setup.sh" --offline >"$main/.cache/land-setup.log" 2>&1 || {
  tail -20 "$main/.cache/land-setup.log" >&2
  exit 1
}
cd "$stage"
if ! bash scripts/check.sh --full; then
  echo "land: the full check failed on the merged result; main did not move" >&2
  exit 1
fi
python3.12 scripts/harness_dev/record.py "$chunk" --merge "$merge" ${claim:+--claim "$claim"}
python3.12 scripts/trace.py
git add docs
git commit -q -m "$chunk §19.3: record evidence, trace and handoff

$trailer"
git -C "$main" merge -q --ff-only "$(git rev-parse HEAD)"
mkdir -p "$main/.cache/check"
cp "$stage/.cache/check/last-full.json" "$main/.cache/check/last-full.json"
echo "land: $chunk is on main as $merge"
