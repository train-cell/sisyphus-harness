#!/usr/bin/env bash
# Measures what the harness itself costs on this computer, against the budgets of plan §7.8.
#
#   scripts/bench_local.sh [--json] [--turn | --tui]
#
# --turn shows where the time of one turn goes instead, and --tui how fast the terminal interface is there and answers a key. It needs a
# release kernel, no model, no account and no network, and works in a temporary folder that goes with it. A miss is shown and does not fail
# the script (§7.8): a busy computer is slow. Exit 6: something is not built or not installed.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=scripts/env.sh
source "$here/env.sh"
unset NODE_OPTIONS
program="$HARNESS_ROOT/packages/cli/test/speed/measure.ts"
options=()
for arg in "$@"; do
  case "$arg" in
    --json) options+=("--json") ;;
    --turn) program="$HARNESS_ROOT/packages/cli/test/speed/show-turn.ts" ;;
    --tui) program="$HARNESS_ROOT/packages/cli/test/speed/tui.ts" ;;
    *)
      echo "scripts/bench_local.sh: unknown argument $arg; use --json, --turn or --tui" >&2
      exit 2
      ;;
  esac
done
kernel="$CARGO_TARGET_DIR/release/harness-kernel"
if [ ! -x "$kernel" ] || [ ! -x "$CARGO_TARGET_DIR/release/harness-code" ]; then
  echo "scripts/bench_local.sh: build it first: cargo build --release --offline -p harness-kernel -p harness-codeidx" >&2
  exit 6
fi
if [ ! -d "$HARNESS_ROOT/packages/cli/node_modules" ]; then
  echo "scripts/bench_local.sh: the packages are not installed (run scripts/setup.sh)" >&2
  exit 6
fi
exec node "$program" "$kernel" ${options[@]+"${options[@]}"}
