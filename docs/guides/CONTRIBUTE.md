# Contribute: build, test and check the core

This guide is for a person who changes the harness itself. The guide for using it is [USE.md](USE.md). The rules of
the project are in [CONTRIBUTING.md](../../CONTRIBUTING.md). The review of the core (Ring 0) is in
[RING0-REVIEW.md](RING0-REVIEW.md).

## Prerequisites

Rust 1.95 or newer, Node 26, pnpm 12, Python 3.12, uv and git. The versions are those of [`Cargo.toml`](../../Cargo.toml), [`package.json`](../../package.json) and [`pyproject.toml`](../../pyproject.toml). The tested system is macOS on Apple silicon.

## Set up the checkout

Setup installs the pinned packages inside the checkout and switches the git hook on. It is run once for each checkout.

<!-- check: reason setup downloads and installs the pinned packages, and takes minutes; it is run by hand -->
```bash
scripts/setup.sh
source scripts/env.sh
```

`scripts/env.sh` puts the caches of the tools in a `.cache` folder of the clone, and the worktrees of one clone share it
(`scripts/env.sh`).

## Build the kernel

<!-- check: reason the build takes minutes and writes into the checkout's target folder; it is run by hand -->
```bash
cargo build --locked --workspace
```

## Run the checks

`scripts/check.sh` is the one check command. Its options:

- `--changed`: the steps that the changed files need.
- `--full`: every step. It takes long, and it is the one to run before a change of the core is handed on.
- `--only step,step`: named steps only. The step names are in `scripts/harness_dev/steps.py`, for example `format`, `lint-rust`, `lint-python`, `types-typescript` and `codegen`.

<!-- check: reason the checks build and test the whole project; they are run by hand -->
```bash
scripts/check.sh --changed
scripts/check.sh --only codegen,private-data
```

The documentation check is the runner in `docs/guides/check/`. It checks the links and the anchors of the Markdown files,
that every code block has its end, and the blocks that carry a marker (`help`, `parse`, `schema` or `reason`). A command
line marked `help` is compared with the real `--help` of the program.

<!-- check: reason the runner is run by hand; it exits with a problem while two blocks of the root README are still open -->
```bash
uv run --locked --offline python docs/guides/check/run.py
```

## The commands of the program

The command lines of the guides that carry the `help` marker are checked against the help of the program. A new command
is added to the guides only when its help says it.

<!-- check: run -->
```bash
sisyphus doctor
```

<!-- check: shows -->
```text
✓ Kernel            harness-kernel 0.1.0, starts with the first run
✓ Learning          off until you switch it on
```

<!-- check: help -->
```bash
sisyphus demo --offline
```

## Before you hand a change on

- Run `scripts/check.sh --changed` on the files you changed, and then `--full` for a change of the core.
- A change of Ring 0, the sealed part of the core, needs a human seal. Read [RING0-REVIEW.md](RING0-REVIEW.md) first.
- A change of a guide is tested by the documentation runner. A new command line must name a command the program has.
- A new network connection must be in the table of the network. [NETWORK.md](../NETWORK.md) is written from that table.

## Who needs what

| Who | Needs | Read |
| --- | --- | --- |
| Users of the binary | Python 3.12, uv and git for the base install; the extras only when you want them | [USE.md](USE.md), sections 1 and 2 |
| Core contributors | The prerequisites above, the build, the checks | this guide |
| Web developers | The local page and its API table | [WEB.md](WEB.md) |
| Optional ML contributors | uv and Python 3.12 for the Python tools in `python/` (see `pyproject.toml`) | [CONTRIBUTE.md](CONTRIBUTE.md), Run the checks |

## Support matrix

| System | Status |
| --- | --- |
| macOS 15 on Apple silicon | Tested: the checks run in CI (`.github/workflows/ci.yml`) |
| Ubuntu 24.04 | Built in CI; marked untested until its CI run passes |
| Windows | Optional. Not in the CI matrix (`docs/PLAN.md`, O7) |

## First contribution

1. Repeat a public case offline, with `sisyphus demo --offline`.
2. Add one failing example for the behaviour you change.
3. Change the smallest package that holds it.
4. Run the focused checks of that package.
5. Attach a cleaned before-and-after receipt: `sisyphus doctor` output with names, paths and keys removed.

## Releases

Two channels are planned: `stable` and `preview` (`docs/PLAN.md`, the release section). Signing keys and publication belong to the owner (`docs/PLAN.md`, the live gate).
