#!/usr/bin/env bash
# Runs the replay demo of plan H14:P0 (milestone M0.3).
#
#   scripts/demo.sh [--json] [--blocked-network]
#
# --blocked-network runs the demo with no network except loopback. It uses macOS sandbox-exec, or on
# Linux `unshare -rn` or `bwrap --unshare-net`. When none of them works, it says so and exits 6 (plan
# H12, unavailable dependency). It never pretends that the network is blocked.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
node_bin="${NODE:-node}"
main="$root/packages/testkit/src/demo/main.ts"

blocked=0
passthrough=()
for arg in "$@"; do
  case "$arg" in
    --blocked-network) blocked=1 ;;
    --json) passthrough+=("--json") ;;
    *)
      echo "scripts/demo.sh: unknown argument $arg; use --json or --blocked-network" >&2
      exit 2
      ;;
  esac
done

if [ "$blocked" -eq 0 ]; then
  exec "$node_bin" "$main" ${passthrough[@]+"${passthrough[@]}"}
fi

# Deny all network calls, then allow only localhost: bind and inbound on localhost, outbound to localhost.
# The broader rule "allow network* (remote ip localhost:*)" was tested and it let a public address through,
# so it is not used here.
profile='(version 1)(allow default)(deny network*)(allow network-bind (local ip "localhost:*"))(allow network-inbound (local ip "localhost:*"))(allow network-outbound (remote ip "localhost:*"))'
if [ -x /usr/bin/sandbox-exec ] && /usr/bin/sandbox-exec -p "$profile" /usr/bin/true 2>/dev/null; then
  exec /usr/bin/sandbox-exec -p "$profile" env HARNESS_DEMO_SANDBOX=macos-sandbox-exec \
    "$node_bin" "$main" --blocked-network ${passthrough[@]+"${passthrough[@]}"}
fi

if [ "$(uname -s)" = "Linux" ]; then
  if command -v unshare >/dev/null 2>&1 && unshare -rn true 2>/dev/null; then
    exec unshare -rn env HARNESS_DEMO_SANDBOX=linux-unshare-net \
      "$node_bin" "$main" --blocked-network ${passthrough[@]+"${passthrough[@]}"}
  fi
  if command -v bwrap >/dev/null 2>&1 && bwrap --unshare-net --ro-bind / / --dev /dev --proc /proc true 2>/dev/null; then
    exec bwrap --ro-bind / / --dev /dev --proc /proc --bind /tmp /tmp --unshare-net \
      env HARNESS_DEMO_SANDBOX=linux-bwrap "$node_bin" "$main" --blocked-network ${passthrough[@]+"${passthrough[@]}"}
  fi
fi

echo "scripts/demo.sh: --blocked-network needs macOS sandbox-exec, or on Linux unshare -rn or bwrap --unshare-net." >&2
echo "scripts/demo.sh: none of them works on this machine, so the demo did not run." >&2
exit 6
