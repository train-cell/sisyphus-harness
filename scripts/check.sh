#!/usr/bin/env bash
# The one check command: scripts/check.sh [--changed | --full] [--only step,step]
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=scripts/env.sh
source "$here/env.sh"
cd "$HARNESS_ROOT"
if [ ! -d .venv ] || [ ! -d node_modules ] || [ ! -x .venv/bin/node ]; then
  echo "check: dependencies are missing; run scripts/setup.sh first" >&2
  exit 2
fi
exec uv run --locked --offline python scripts/harness_dev/check.py "$@"
