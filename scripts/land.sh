#!/usr/bin/env bash
# Merge reviewed chunks or a gate (plan §19.2 step 5): scripts/land.sh M1.4 "short claim"
# A batch names several: scripts/land.sh M4.3 "claim" M4.4 "claim". Each branch gets a merge commit of
# its own, one after the other, and the result of all of them is checked once (docs/DECISIONS.md, D54).
# The merge is built and fully checked in its own work folder. main moves in one single step at the
# end, and only when everything before it passed.
set -euo pipefail
: "${1:?usage: scripts/land.sh CHUNK [CLAIM] [CHUNK CLAIM ...]}"
chunks=()
claims=()
while [ $# -gt 0 ]; do
  chunks+=("$1")
  claims+=("${2:-}")
  shift
  [ $# -eq 0 ] || shift
done
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
main="$(dirname "$(git -C "$here" rev-parse --path-format=absolute --git-common-dir)")"
stage="$main/.worktrees/_merge"
trailer="${HARNESS_COMMIT_TRAILER:-}"

fail() {
  echo "land: $1; main did not move" >&2
  exit 1
}

is_gate=""
is_name='^(M[0-9]\.[0-9]|gate-M[0-8])$'
for at in "${!chunks[@]}"; do
  chunk="${chunks[$at]}"
  [[ "$chunk" =~ $is_name ]] || fail "$chunk is not the name of a chunk or a gate"
  # `land.sh M4.3 M4.4` would land one of them, with the name of the other as its claim.
  [[ ! "${claims[$at]}" =~ $is_name ]] || fail "${claims[$at]} stands in the place of a claim of $chunk"
  # A gate asks whether its chunks are done. So nothing comes after a gate but a later one
  # (docs/DECISIONS.md, D314).
  if [[ "$chunk" != gate-* ]]; then
    [ -z "$is_gate" ] || fail "$is_gate must be the last one of its batch, or gates alone follow it"
  else
    [[ -z "$is_gate" || "$chunk" > "$is_gate" ]] || fail "$chunk comes before $is_gate"
    is_gate="$chunk"
  fi
done
[ -z "$(printf '%s\n' "${chunks[@]}" | sort | uniq -d)" ] || fail "one name stands there twice"
mkdir -p "$main/.cache"
lock="$main/.cache/land.lock"
mkdir "$lock" 2>/dev/null || fail "another landing is running (if you are sure it is not, remove $lock)"
trap 'rmdir "$lock"' EXIT
# Git takes its hooks from `.githooks` of the folder in which it works (`scripts/setup.sh`). In the next
# steps that is a folder with the files of a branch, and nothing of a branch starts before it may land.
# A branch can also ask for `git-lfs` of the person and say in `.lfsconfig` which address that one calls.
export GIT_CONFIG_COUNT=3 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null \
  GIT_CONFIG_KEY_1=filter.lfs.process GIT_CONFIG_VALUE_1="" \
  GIT_CONFIG_KEY_2=filter.lfs.required GIT_CONFIG_VALUE_2=false

# Cheap questions first: the check takes minutes.
[ "$(git -C "$main" symbolic-ref --quiet --short HEAD)" = main ] || fail "the checkout $main is not on main"
[ -z "$(git -C "$main" status --porcelain)" ] || fail "main has uncommitted changes"
for chunk in "${chunks[@]}"; do
  folder="$main/.worktrees/$chunk"
  if [ -d "$folder" ] && [ -n "$(git -C "$folder" status --porcelain)" ]; then
    fail "build/$chunk has uncommitted changes"
  fi
  git -C "$main" cat-file -e "refs/heads/build/$chunk:docs/trace/$chunk.md" 2>/dev/null ||
    fail "build/$chunk has no trace file"
  # A gate stands on the one before it, which has passed on main or lands in this batch.
  [[ "$chunk" == gate-M[1-8] ]] || continue
  before="gate-M$((${chunk#gate-M} - 1))"
  [[ " ${chunks[*]} " != *" $before "* ]] || continue
  git -C "$main" show "main:docs/trace/$before.md" 2>/dev/null | grep -c '^Status: done$' >/dev/null ||
    fail "$before, which $chunk stands on, has not passed"
done

# Bring the stage back to an untouched main, whatever an earlier try left behind.
git -C "$main" worktree prune
[ -d "$stage" ] || git -C "$main" worktree add -q --detach "$stage" main
# The next commands delete files, so this must really be the stage and not the main checkout.
[ "$(git -C "$stage" rev-parse --show-toplevel)" = "$stage" ] || fail "$stage is not a work folder of its own"
git -C "$stage" reset -q --hard
git -C "$stage" clean -ffdxq -e .cache -e node_modules -e .venv
git -C "$stage" checkout -q --detach main
merges=()
for at in "${!chunks[@]}"; do
  chunk="${chunks[$at]}" claim="${claims[$at]}" branch="build/${chunks[$at]}"
  # Without a commit of its own a chunk would be recorded with the merge of somebody else.
  if git -C "$stage" merge-base --is-ancestor "$branch" HEAD; then
    fail "$branch brings nothing that is not there already"
  fi
  if ! git -C "$stage" merge -q --no-ff "$branch" -m "$chunk: merge reviewed work${claim:+ ($claim)}

$trailer"; then
    git -C "$stage" merge --abort
    fail "$branch conflicts with main or with the branch before it; merge that into the branch first"
  fi
  merges+=("$(git -C "$stage" rev-parse --short=12 HEAD)")
done
# What will stand on main: a later branch may have written the last words about an earlier one.
for chunk in "${chunks[@]}"; do
  for key in Reviews Verified; do
    grep -q "^$key: ." "$stage/docs/trace/$chunk.md" || fail "docs/trace/$chunk.md has no line '$key: ...'"
  done
done
# Once the owner has sealed Ring 0, only a commit of the owner on main changes it, and no landing does
# (plan §6.1, §6.3). The seal, the list and the program that compares are those of main: a branch could
# bring its own. The first question sees every change of a branch, the second one what is wrong on main.
if git -C "$main" cat-file -e main:policy/RING0.sha256 2>/dev/null; then
  judge=(python3.12 -I -B "$main/scripts/harness_dev/ring0.py" --root "$stage")
  "${judge[@]}" --since main || fail "Ring 0 is sealed, and only the owner changes these files, on main"
  "${judge[@]}" --verify || fail "Ring 0 is sealed, and main differs from its seal"
elif [ -e "$stage/policy/RING0.sha256" ] || [ -L "$stage/policy/RING0.sha256" ]; then
  # The kernel would take it for the word of the owner, and it can even fit.
  fail "a branch brings a seal, and only the owner seals Ring 0, on main"
fi
unset GIT_CONFIG_{COUNT,KEY_0,VALUE_0,KEY_1,VALUE_1,KEY_2,VALUE_2}
bash "$stage/scripts/setup.sh" >"$main/.cache/land-setup.log" 2>&1 || {
  tail -20 "$main/.cache/land-setup.log" >&2
  fail "setup failed"
}

cd "$stage"
bash scripts/check.sh --full || fail "the full check failed on the merged result"
if [ -n "$is_gate" ]; then
  bash scripts/no-network.sh bash scripts/check.sh --only build-rust,build-web,test-rust,test-typescript,test-python ||
    fail "the tests without a network failed"
fi
commit_records() {
  git add docs/EVIDENCE-LEDGER.md docs/HANDOFF.md
  git commit -q -m "$1 §19.3: record evidence, trace and handoff

$trailer"
}
waiting=()
for at in "${!chunks[@]}"; do
  chunk="${chunks[$at]}" claim="${claims[$at]}"
  # A gate asks whether the records of all before it are committed. They are still only on the stage.
  if [[ "$chunk" == gate-* ]] && [ "${#waiting[@]}" -gt 0 ]; then
    commit_records "${waiting[*]}"
    waiting=()
  fi
  python3.12 scripts/harness_dev/record.py "$chunk" --merge "${merges[$at]}" ${claim:+--claim "$claim"} ||
    fail "the result of $chunk could not be recorded"
  git add "docs/trace/$chunk.md"
  waiting+=("$chunk")
done
python3.12 scripts/trace.py || fail "the trace is not complete"
git add docs/EVIDENCE-LEDGER.md docs/HANDOFF.md
rest="$(git status --porcelain | grep -v '^M  ' || true)"
[ -z "$rest" ] || fail "the check left files behind: $rest"
commit_records "${waiting[*]}"
# The check took long. If somebody has left main meanwhile, the next command would move another branch.
[ "$(git -C "$main" symbolic-ref --quiet --short HEAD)" = main ] || fail "the checkout $main is not on main any more"
git -C "$main" merge -q --ff-only "$(git rev-parse HEAD)" || fail "main changed in the meantime"
mkdir -p "$main/.cache/check"
cp "$stage/.cache/check/last-full.json" "$main/.cache/check/last-full.json"
if [ -n "$is_gate" ]; then
  cp "$stage/.cache/check/last-no-network.json" "$main/.cache/check/last-no-network.json"
fi
for at in "${!chunks[@]}"; do
  echo "land: ${chunks[$at]} is on main as ${merges[$at]}"
done
