# Handoff

Read this first after an interruption, then `git log --oneline -15` and `git status`.

## State

<!-- table:start -->
<!-- table:end -->

## How to continue

- One chunk: `scripts/worktree.sh M1.4` prepares the folder and the trace file, `scripts/land.sh M1.4`
  merges it after both reviews, with the full check.
- One gate: write `docs/trace/gate-M1.md`, then `scripts/gate.py M1`.
- The whole plan: `scripts/trace.py --all`.

## Work in progress

M0.1 is being built.

## Open problems

None.
