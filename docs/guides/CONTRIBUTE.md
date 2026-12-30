# Contribute: build, test and check the core

This guide is for a person who changes the harness itself. The guide for using it is [USE.md](USE.md). The rules of
the project are in [CONTRIBUTING.md](../../CONTRIBUTING.md). The review of the core (Ring 0) is in
[RING0-REVIEW.md](RING0-REVIEW.md).

## Prerequisites

Rust 1.95 or newer, Node 26, pnpm 12, Python 3.12, uv and git. The versions are those of [`Cargo.toml`](../../Cargo.toml), [`package.json`](../../package.json) and [`pyproject.toml`](../../pyproject.toml). The tested system is macOS on Apple silicon.
No test needs an account, a key, a graphics card or a paid model.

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

This is the kernel for tests. It keeps keys only in memory, so no test can touch your keychain, and it can be told to fail at one place.
`scripts/env.sh` names it for its terminal. To use the harness for your own work, build the other one with `--release`, in a terminal
without `scripts/env.sh` ([USE.md](USE.md#1-install-the-base)).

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

To run one file of tests, name it:

<!-- check: reason these run tests of the checkout, and need the kernel for tests; they are started by hand -->
```bash
node_modules/.bin/vitest run packages/cli/test/gateway-whatsapp.test.ts
.venv/bin/python -m pytest python/tests/harness_protocol/test_brand.py
cargo test --locked -p harness-ledger --test brake
```

Give pytest one file or a few. Without a name it takes every test of `python/`, `scripts/` and `docs/guides/check` in one program, which lasts for hours
and which nobody has seen to its end. `scripts/check.sh` starts it once for each file, and for those in `packaging/` too.

The check of the documentation is a program of its own. It reads every Markdown file of the repository, follows each link inside it, and looks at
each code block. It takes some minutes, and it needs no network:

<!-- check: reason this is the runner itself, and it would start itself without an end -->
```bash
uv run --locked --offline python docs/guides/check/run.py
```

The README has a check of its own. It makes a new clone of your last commit, with an empty home, and does what the README says, line by line. Everything comes
out of the caches of your checkout, and the clone is removed at the end. The build of the kernel is a part of it and takes minutes and some gigabytes;
`--no-build` leaves that line out. The kernel that is built there is never started, because it would write into your keychain. The one for tests of your checkout
(`.cache/target/debug`) runs in its place:

<!-- check: reason it builds everything in a new clone and takes minutes; it is started by hand after a change of the README -->
```bash
uv run --locked --offline python docs/guides/check/fresh_clone.py
```

## Write a guide

Each code block says in a comment above it how it is checked:

| Comment | What happens |
| --- | --- |
| `<!-- check: run -->` | The block runs in an empty temporary home. `exit=N` names the exit code that it has to give, `timeout=S` the seconds that it may take (900 at most), and `at=checkout` starts it in the folder of the repository |
| `<!-- check: shows -->` | The output that the block before it has to give, line by line. A `…` stands for what is different each time. A line of dots alone would fit everything, so it is refused |
| `<!-- check: help WHY -->` | The program reads each command, and each option has to stand in its help. Nothing of it is done. WHY says why the block is not run |
| `<!-- check: parse -->`, `<!-- check: schema NAME -->` | JSON or TOML is read, or compared with one of our schemas |
| `<!-- check: reason WHY -->` | Nothing is done with it, and WHY says why. A block with commands of the program alone takes `help` instead |

A block without such a comment is an error, and so is one that the check cannot read: begin it with three backquotes at the start of a line, and write behind
them a language that it knows, or nothing. A block that runs may never ask a model or store a key: whoever runs the check has real ones. On a Mac a wall stands around it: it writes into its
own temporary home alone, does not see yours, and reaches no other computer and no key. On Linux there is no such wall. A program that a block leaves at work is an
error too. The wall is no prison, so read a change of a guide like a change of a test before you run it.
A number in the text needs a link to the place it comes from. A text for people names no part of our plan and no number of a decision.

## Try the commands of the program

These two show whether your build works. `sisyphus` is the `alias` of [USE.md](USE.md#1-install-the-base):

<!-- check: run -->
```bash
sisyphus doctor
```

<!-- check: shows -->
```text
✓ Kernel            harness-kernel 0.1.0, starts with the first run
✓ Learning          off until you switch it on
```

<!-- check: run timeout=600 -->
```bash
sisyphus demo --offline
```

<!-- check: shows -->
```text
✓ The demo passed
```

## Before you hand a change on

- Run `scripts/check.sh --changed` on the files you changed, and then `--full` for a change of the core.
- Ring 0, the protected core, changes only with a person who has read the change. Read [RING0-REVIEW.md](RING0-REVIEW.md) first.
- A change of a guide is tested by the documentation runner. A new command line must name a command the program has.
- A new network connection must be in the table of the network. [NETWORK.md](../NETWORK.md) is written from that table.

## The papers of the build

Some pages are notes of how this program was built, and no guide needs them: [HANDOFF](../HANDOFF.md) with the state and what comes next, the folder
[docs/trace](../trace) with the proof of each demand of the plan, and the report for the owner, `docs/MORNING-REPORT.md`, in Greek. When they leave the
repository one day, only the links in `README.md`, `README.el.md`, `ARCHITECTURE.md` and this page break.

## Who needs what

| Who | Needs | Read |
| --- | --- | --- |
| Users of the binary | Nothing but the archive, when there is a release. There is none yet, so today they build it from a clone | [USE.md](USE.md), section 1 |
| Core contributors | The prerequisites above, the build, the checks | this guide |
| Web developers | Node 26 and pnpm 12, and for the tests in the browser Chromium for Playwright | [PAGE.md](PAGE.md), [STUDIO.md](STUDIO.md) |
| Optional ML contributors | uv and Python 3.12, and a model server on their computer. No test needs one | [ARENA.md](ARENA.md), [DISTILLATION.md](DISTILLATION.md) |

## Support matrix

| System | Status |
| --- | --- |
| macOS on Apple silicon | Tested, on one computer |
| Linux (Ubuntu 24.04) | Prepared in the public check, and untested until that check has run (`.github/workflows/ci.yml`) |
| Windows | Not supported yet. Its rules are written, and nothing of them has run there ([WINDOWS.md](WINDOWS.md)). Optional, after the first release |

The public check (CI) is written and switched off as long as the repository is private.

## First contribution

Four things are small enough for a first time. For each of them there is an example to copy, and one command that says yes or no. None of them needs a graphics
card, a paid model, a key or a private set of tasks. Start them in the folder of the repository, after `source scripts/env.sh`.

| What | The example to copy | How long the command takes |
| --- | --- | --- |
| [A public regression case](#a-public-regression-case) | [`evals/dev/tasks/py-invoice-rounding`](../../evals/dev/tasks/py-invoice-rounding/task.toml) | seconds |
| [A translation](#a-translation) | [`apps/web/src/studio/away/words.ts`](../../apps/web/src/studio/away/words.ts) | seconds |
| [A tool for the model](#a-tool-for-the-model) | [`templates/organs/toolpack_template`](../../templates/organs/toolpack_template/README.md) | seconds, with a built kernel |
| [A journey through the page](#a-journey-through-the-page) | [`apps/web/e2e/journey.spec.ts`](../../apps/web/e2e/journey.spec.ts) | a minute, with a built kernel and Chromium |

A provider of models is a fifth one, with [its own list](PROVIDERS.md#a-new-provider).

Then:

1. Repeat a public case offline, with `sisyphus demo --offline`, so that you know that your build works.
2. Copy the example, give it a name of its own, and change it until the command says no. That is your failing example.
3. Change the smallest package that makes it say yes.
4. Run the quick checks of what you changed: `scripts/check.sh --changed`.
5. Attach what the command said before and after. A `sisyphus doctor` output helps too, with names, paths and keys removed.

### A public regression case

A case is a small project with a mistake in it, a task in words, the right answer and at least ten wrong ones. The command gives the grader all of
them: it says yes only when the right one passes and each wrong one is refused. [TASKS.md](TASKS.md) says what each file is.

<!-- check: reason docs/guides/check/tests/test_first_contribution.py starts this line, for the example and for a broken copy of it -->
```bash
uv run --locked --offline python -m harness_eval.graders self-test --root . --task py-invoice-rounding
```

### A translation

The page speaks English and Greek. Each part of it has a file `words.ts` with the English words first and the Greek ones after them, under the same names. The command
says no when a word is missing in one of them, when one is too many, or when a sentence loses the place for its number or name. Whether a sentence is a
good one, only a person who speaks the language can say. A third language is more than a first contribution, because nothing is prepared for it.

<!-- check: reason docs/guides/check/tests/test_first_contribution.py starts this line, for the example and for a broken copy of it -->
```bash
pnpm exec tsc --noEmit -p apps/web/tsconfig.json
```

### A tool for the model

A tool is a plugin: a folder with what it is called, a small program, and the inputs that it has to refuse. The command starts a kernel of its own in a
temporary folder, tries all of that, and prints a report. It ends with 0 only when everything has passed. [PLUGINS.md](PLUGINS.md) explains each check.

<!-- check: reason docs/guides/check/tests/test_first_contribution.py starts this line, for the example and for a broken copy of it -->
```bash
node packages/organ-sdk/src/cli.ts check templates/organs/toolpack_template
```

### A journey through the page

A journey is what a person does in the page, from the sign-in to what they see at the end. A real browser does it, with the real server and a kernel in a home of its
own. `pnpm exec playwright install --only-shell chromium` fetches that browser once. The last word of the command is a part of the name of your file.

<!-- check: reason apps/web/e2e/journey-says-no.spec.ts starts the same program, for the example and for a broken copy of it -->
```bash
pnpm exec playwright test -c apps/web/playwright.config.ts journey
```

## Releases

Two channels are planned: `stable` and `preview` (`docs/PLAN.md`, the release section). Signing keys and publication belong to the owner (`docs/PLAN.md`, the live gate).
