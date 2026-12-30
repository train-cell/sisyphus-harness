#!/usr/bin/env bash
# Runs a command without a network, except loopback and Unix sockets, and passes its exit code on:
#
#   scripts/no-network.sh scripts/check.sh --only build-rust,build-web,test-rust,test-typescript,test-python
#
# Before the command starts, a probe behind the same wall shows that direct connections and name
# lookups are refused. When this machine has no such wall, or the probe finds a hole, nothing runs and
# it exits 6. The command finds HARNESS_NO_NETWORK=1 in its environment.
#
# The wall holds the command and its children, with three exceptions. A program that a child starts with
# `sandbox-exec` has only the wall of its own profile. Four other programs are outside (`ps`,
# `top`, `sshd-auth` and the Chromium of the tests, see below). A service of the system that a child asks for
# help (a browser, a download service, launchd) works outside. Programs on this machine that listen
# on loopback or on a Unix socket (Docker, an SSH agent) can be reached, and what they send on is
# their own.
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
(deny mach-lookup (global-name "com.apple.dnssd.service"))
(allow process-exec* (with no-sandbox) (literal "/bin/ps") (literal "/usr/bin/top") (literal "/usr/bin/sandbox-exec") (literal "/usr/libexec/sshd-auth"))
(allow process-exec* (with no-sandbox) (require-all (subpath (param "BROWSERS")) (regex #"/chrome-headless-shell$")))'
# Names are looked up by a service of the system, over a socket or over Mach. Both ways are closed.
# The last two lines let five programs out. `ps` and `top` have special rights and do not start in a
# sandbox. A sandbox cannot begin inside another one, so a test that builds its own wall needs `sandbox-exec`
# outside of this one, and the profile of the test decides about the network then. For the same reason
# two programs are outside that close themselves in. The helper with which `sshd` looks at a key has no
# network then, and `sshd` and every command that it starts stay behind this wall. The Chromium of the
# tests shuts in each page, and its one way is the door of the program that starts it
# (`packages/browser/src/run.ts`). The door is behind this wall, and `wall.test.ts` looks for another way.
# The tests in `apps/web/e2e` start the same Chromium without a door, so they may not join such a run.

# Most callers have not read `env.sh`, which says where that Chromium lies.
browsers="$(. "$here/env.sh" >/dev/null 2>&1 && cd "$PLAYWRIGHT_BROWSERS_PATH" 2>/dev/null && pwd -P)" || browsers=/var/empty

if ! /usr/bin/sandbox-exec -D "BROWSERS=$browsers" -p "$profile" /usr/bin/true 2>/dev/null; then
  echo "no-network: this machine has no sandbox-exec, or this runs inside a sandbox already" >&2
  exit 6
fi
if ! /usr/bin/sandbox-exec -D "BROWSERS=$browsers" -p "$profile" python3.12 -I "$here/harness_dev/network_probe.py" >&2; then
  echo "no-network: the network is not closed, so nothing ran" >&2
  exit 6
fi
HARNESS_NO_NETWORK=1 exec /usr/bin/sandbox-exec -D "BROWSERS=$browsers" -p "$profile" "$@"
