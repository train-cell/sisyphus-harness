#!/usr/bin/env bash
# Runs a command without a network, except loopback and Unix sockets, and passes its exit code on:
#
#   scripts/no-network.sh scripts/check.sh --only test-rust,test-typescript,test-python
#
# Before the command starts, a probe behind the same wall shows that every way out is refused. When
# this machine has no such wall, or the probe finds a hole, nothing runs and it exits 6.
# It exists for macOS; the demo closes the network on Linux too (`scripts/demo.sh --blocked-network`).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
[ "$#" -gt 0 ] || { echo "no-network: name the command to run" >&2; exit 2; }

# An outgoing connection is judged by where it goes. A rule about its own end, such as
# `(allow network* (local ip "localhost:*"))`, would let every one through.
profile='(version 1)
(allow default)
(deny network*)
(allow network-bind (local ip "localhost:*"))
(allow network-inbound (local ip "localhost:*"))
(allow network-outbound (remote ip "localhost:*"))
(allow network* (local unix-socket))
(allow network* (remote unix-socket))
(deny network-outbound (literal "/private/var/run/mDNSResponder"))
(allow process-exec* (with no-sandbox) (literal "/bin/ps") (literal "/usr/bin/sandbox-exec"))'
# The last line lets two programs of the system out. `ps` has special rights and does not start in a
# sandbox. A sandbox cannot begin inside another one, so a test that builds its own wall needs that
# program outside of this one, and the profile of the test decides about the network then.

if ! /usr/bin/sandbox-exec -p "$profile" /usr/bin/true 2>/dev/null; then
  echo "no-network: this machine has no sandbox-exec, or this runs inside a sandbox already" >&2
  exit 6
fi
if ! /usr/bin/sandbox-exec -p "$profile" python3.12 -I "$here/harness_dev/network_probe.py" >&2; then
  echo "no-network: the network is not closed, so nothing ran" >&2
  exit 6
fi
exec /usr/bin/sandbox-exec -p "$profile" "$@"
