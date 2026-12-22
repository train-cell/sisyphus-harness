#!/usr/bin/env bash
# Source this file: `source scripts/env.sh`. It keeps every cache inside the project (plan §19.6).
# Download caches are shared by all worktrees of this checkout; build output stays per worktree,
# because two worktrees that share a Cargo target folder overwrite each other's binaries.

_harness_self="${BASH_SOURCE[0]:-${(%):-%x}}"
HARNESS_ROOT="$(cd "$(dirname "$_harness_self")/.." && pwd -P)"
export HARNESS_ROOT

_harness_common="$(git -C "$HARNESS_ROOT" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
if [ -n "$_harness_common" ] && [ "$(basename "$_harness_common")" = ".git" ]; then
  HARNESS_SHARED_CACHE="$(dirname "$_harness_common")/.cache"
else
  HARNESS_SHARED_CACHE="$HARNESS_ROOT/.cache"
fi
export HARNESS_SHARED_CACHE

export CARGO_HOME="$HARNESS_SHARED_CACHE/cargo"
export CARGO_TARGET_DIR="$HARNESS_ROOT/.cache/target"
# pnpm 12 reads only pnpm_config_*; npm_config_* is ignored and would fall back to the global store.
export pnpm_config_store_dir="$HARNESS_SHARED_CACHE/pnpm-store"
export pnpm_config_cache_dir="$HARNESS_SHARED_CACHE/pnpm-cache"
export pnpm_config_state_dir="$HARNESS_SHARED_CACHE/pnpm-state"
export npm_config_cache="$HARNESS_SHARED_CACHE/npm-cache"
export UV_CACHE_DIR="$HARNESS_SHARED_CACHE/uv"
export UV_PYTHON_DOWNLOADS=never
export UV_PROJECT_ENVIRONMENT="$HARNESS_ROOT/.venv"
export PLAYWRIGHT_BROWSERS_PATH="$HARNESS_SHARED_CACHE/playwright"
export HARNESS_KERNEL_BIN="$CARGO_TARGET_DIR/debug/harness-kernel"

# Fixed, neutral environment for tests and tools.
export PYTHONDONTWRITEBYTECODE=1
export DO_NOT_TRACK=1
export NEXT_TELEMETRY_DISABLED=1
export npm_config_update_notifier=false
export npm_config_fund=false
export npm_config_audit=false

mkdir -p "$HARNESS_SHARED_CACHE" "$HARNESS_ROOT/.cache/check"
unset _harness_self _harness_common
