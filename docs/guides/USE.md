# Use Sisyphus: install, first task, first screen, undo

This guide is for a person who wants to use the harness on a project, not to change it. The developer guide is
[CONTRIBUTE.md](CONTRIBUTE.md). The guide in Greek, in plain words, is [GREEK.md](GREEK.md).

## 1. Install the base

Sisyphus is installed from a clone of the repository. The base install needs Rust 1.95 or newer, Node 26, pnpm 12,
Python 3.12, uv and git. The tested system is macOS on Apple silicon. Linux is marked untested until its continuous
integration runs, and Windows is optional (`docs/PLAN.md`, O7).

<!-- check: reason the install downloads the pinned packages once and builds the kernel, so it is run by hand, not by the check -->
```bash
scripts/setup.sh
source scripts/env.sh
cargo build --locked --workspace
```

`scripts/env.sh` sets the folders for this terminal, and the caches of the tools are kept in the `.cache` folder of the
clone (`scripts/env.sh`).

Until a `sisyphus` command is on your path, use the program through this alias. It is the same program.

<!-- check: reason an alias that names the program by its path, not a command of the program -->
```bash
alias sisyphus="node $PWD/packages/cli/src/bin.ts"
```

## 2. Extras

Each extra is added when you want it.

- **A model on this computer.** A model server that runs here (for example Ollama) is found by `sisyphus models find`.
- **A model from a provider.** You add the provider with `sisyphus models add` and keep its key with `sisyphus key set`. The key is kept under a name.
- **The page in the browser.** `sisyphus web` opens the page on this computer only, on port 7420 (`packages/bff/src/server.ts`).

<!-- check: help -->
```bash
sisyphus models find
sisyphus web
```

## 3. Check the computer

`doctor` looks and changes nothing. It sends no key and starts no model. It says what works, what is missing, and the next step (`packages/cli/src/doctor/checks.ts`).

<!-- check: run -->
```bash
sisyphus doctor
```

<!-- check: shows -->
```text
✓ Kernel            harness-kernel 0.1.0, starts with the first run
✓ Learning          off until you switch it on
```

## 4. A first task without risk

`demo --offline` runs a whole task on made-up projects, with recorded answers in place of a model. The demo's world is a
temporary folder, and nothing stays outside it (`packages/cli/src/demo/scene.ts`). It shows how the program works, not
how good a model is (`packages/cli/src/demo/report.ts`).

<!-- check: help -->
```bash
sisyphus demo --offline
```

## 5. Your first task

Go into a project folder, and say the task in your own words. Without `--mode`, every change is asked about first. For
a first look, use `plan`, which changes nothing.

<!-- check: help -->
```bash
sisyphus run --mode plan "Explain what this project does"
sisyphus run "Fix the failing test in src/dates"
```

The modes are `ask` (the default: every change is asked about first), `plan` (nothing is changed, you get a plan),
`accept-edits` (it changes files in the scope of the task without asking) and `worktree` (it works in its own copy, on
a branch of its own).

## 6. Read the first screen

When a task starts, its header names the project and the branch it works on, what it may do without asking, and
its limits: turns, tokens, cost and time. Each step follows, with its name. At the end you see whether the checks
passed, how many receipts (the evidence) were kept, what the run cost, and whether anything went outside this
computer. The line `Network` says whether anything tried to leave this computer.

The demo shows the same screen. Its last line says whether the demo passed.

## 7. Undo

A change that the harness made in itself can be taken back. `undo` takes back one change, and `last` is the newest one.
The later changes that stand on it go with it, and you see them first. `restore --last-good` brings everything back to
the last state that was known to be good. It needs no model. Files that you have edited since are shown, and they stay
as they are.

<!-- check: help -->
```bash
sisyphus undo last
```

<!-- check: run -->
```bash
sisyphus restore --last-good
```

<!-- check: shows -->
```text
There is no good state yet. The first change writes it down.
```

## 8. Where things are

Your own data is in the app home folder (`~/.sisyphus`, or the folder that `APP_HOME` names). The harness sends a change to the public project only when you start it, after an automatic scan removes personal paths, names and secrets. Local changes to the core stay on an overlay branch on your computer (`docs/PLAN.md`, the overlay table). Keys are kept in the system keychain (macOS) or the Secret Service (Linux), and in an encrypted file where neither exists (`crates/harness-trust/src/secrets/store.rs`).

Data is kept in the folder `.sisyphus` in your home folder. The variable `APP_HOME` moves it. A key is not printed: it
goes to the kernel and does not come back (`packages/cli/src/commands/key.ts`). `sisyphus key status NAME` says only
whether a key is kept under that name.

## Not on this branch yet

WhatsApp, the phone, the desktop app, the lasting program and the installers are not on this branch. Where the text
names them, it says `later`.
