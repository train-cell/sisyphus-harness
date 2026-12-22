#!/usr/bin/env bash
# Seal Ring 0 (plan §6.3). ONLY THE OWNER runs this, after reading docs/guides/RING0-REVIEW.md.
# It writes the checksum of every Ring 0 file to policy/RING0.sha256. Build agents and the harness
# itself never call it: it refuses to run without a person at a terminal.
#
#   scripts/seal_ring0.sh            seal after a typed confirmation
#   scripts/seal_ring0.sh --verify   compare the files with the seal, change nothing
#   scripts/seal_ring0.sh --list     show which files belong to Ring 0
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
root="$(cd "$here/.." && pwd -P)"
python="${HARNESS_PYTHON:-python3.12}"

case "${1:-}" in
  --verify | --list)
    exec "$python" "$here/harness_dev/ring0.py" --root "$root" "${1}"
    ;;
  "")
    if [ ! -t 0 ] || [ ! -t 1 ]; then
      echo "seal_ring0: refused. Only the owner seals Ring 0, at a terminal." >&2
      exit 4
    fi
    if [ -n "${CLAUDECODE:-}${CODEX_SANDBOX:-}${HARNESS_AGENT:-}" ]; then
      echo "seal_ring0: refused. An agent session cannot seal Ring 0." >&2
      exit 4
    fi
    if [ -n "$(git -C "$root" status --porcelain)" ]; then
      echo "seal_ring0: commit or remove your changes first." >&2
      exit 2
    fi
    echo "You are about to seal Ring 0. Afterwards only a person may change these files:"
    "$python" "$here/harness_dev/ring0.py" --root "$root" --list | tail -1
    echo "Read docs/guides/RING0-REVIEW.md first."
    printf 'Type SEAL to continue: '
    read -r answer
    if [ "$answer" != "SEAL" ]; then
      echo "seal_ring0: nothing was changed." >&2
      exit 3
    fi
    exec "$python" "$here/harness_dev/ring0.py" --root "$root" --write
    ;;
  *)
    echo "usage: scripts/seal_ring0.sh [--verify | --list]" >&2
    exit 2
    ;;
esac
