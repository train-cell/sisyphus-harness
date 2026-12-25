#!/usr/bin/env bash
# Seal Ring 0 (plan §6.3). ONLY THE OWNER runs this, after reading docs/guides/RING0-REVIEW.md.
# It writes the checksum of every Ring 0 file to policy/RING0.sha256. Build agents and the harness
# itself never call it: scripts/harness_dev/ring0.py refuses without a person at a terminal.
#
#   scripts/seal_ring0.sh            seal after a typed confirmation
#   scripts/seal_ring0.sh --verify   compare the files with the seal, change nothing
#   scripts/seal_ring0.sh --list     show which files belong to Ring 0
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
case "${1:-}" in
  "") action=--write ;;
  --verify | --list) action="$1" ;;
  *)
    echo "usage: scripts/seal_ring0.sh [--verify | --list]" >&2
    exit 2
    ;;
esac
exec "${HARNESS_PYTHON:-python3.12}" "$here/harness_dev/ring0.py" --root "$here/.." "$action"
