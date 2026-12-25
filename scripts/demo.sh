#!/usr/bin/env bash
# Runs the replay demo of plan H14:P0 (milestone M0.3).
#
#   scripts/demo.sh [--json] [--blocked-network]
#
# --blocked-network runs the demo with no network except loopback. It uses macOS sandbox-exec, or on
# Linux `bwrap --unshare-net` or `unshare -rn`. When none of them works, it says so and exits 6 (plan
# H12, unavailable dependency). It never pretends that the network is blocked.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
node_bin="${NODE:-node}"
main="$root/packages/testkit/src/demo/main.ts"
# The demo depends on nothing private: options of the user's own Node programs stay out.
unset NODE_OPTIONS

blocked=0
arguments=("$main")
for arg in "$@"; do
  case "$arg" in
    --blocked-network) blocked=1 ;;
    --json) arguments+=("--json") ;;
    *)
      echo "scripts/demo.sh: unknown argument $arg; use --json or --blocked-network" >&2
      exit 2
      ;;
  esac
done

unavailable() {
  echo "scripts/demo.sh: $1, so the demo did not run." >&2
  exit 6
}

command -v "$node_bin" >/dev/null 2>&1 || unavailable "Node is not installed"
"$node_bin" -e 'process.exit(Number.parseInt(process.versions.node, 10) >= 26 ? 0 : 1)' ||
  unavailable "this is not Node 26 or newer"
command -v git >/dev/null 2>&1 || unavailable "git is not installed"
[ -d "$root/packages/testkit/node_modules" ] ||
  unavailable "the packages are not installed (run scripts/setup.sh)"

if [ "$blocked" -eq 0 ]; then
  exec "$node_bin" "${arguments[@]}"
fi
arguments=("$main" --blocked-network "${arguments[@]:1}")

case "$(uname -s)" in
  Darwin)
    # Deny all network calls, then allow only localhost: bind and inbound on localhost, outbound to
    # localhost. The broader rule "allow network* (remote ip localhost:*)" was tested and it let a public
    # address through, so it is not used here. The last rule closes the second door of the service that
    # looks names up. Its first one is a Unix socket, which the first rule closes.
    profile='(version 1)(allow default)(deny network*)(allow network-bind (local ip "localhost:*"))(allow network-inbound (local ip "localhost:*"))(allow network-outbound (remote ip "localhost:*"))(deny mach-lookup (global-name "com.apple.dnssd.service"))'
    if /usr/bin/sandbox-exec -p "$profile" /usr/bin/true 2>/dev/null; then
      exec /usr/bin/sandbox-exec -p "$profile" env HARNESS_DEMO_SANDBOX=macos-sandbox-exec \
        "$node_bin" "${arguments[@]}"
    fi
    ;;
  Linux)
    # bwrap first: it switches the loopback interface of the new network on by itself.
    temporary="${TMPDIR:-/tmp}"
    box=(bwrap --ro-bind / / --dev /dev --proc /proc --bind "$temporary" "$temporary" --unshare-net --)
    if command -v bwrap >/dev/null 2>&1 && "${box[@]}" true 2>/dev/null; then
      exec "${box[@]}" env HARNESS_DEMO_SANDBOX=linux-bwrap "$node_bin" "${arguments[@]}"
    fi
    # A new network of unshare has its loopback interface off, and the demo needs it.
    if command -v unshare >/dev/null 2>&1 && unshare -rn sh -c 'ip link set lo up' 2>/dev/null; then
      # shellcheck disable=SC2016 # $@ belongs to the inner shell.
      exec unshare -rn sh -c 'ip link set lo up && exec "$@"' sh \
        env HARNESS_DEMO_SANDBOX=linux-unshare-net "$node_bin" "${arguments[@]}"
    fi
    ;;
esac

echo "scripts/demo.sh: --blocked-network needs macOS sandbox-exec, or on Linux bwrap or unshare with ip." >&2
unavailable "none of them works on this machine"
