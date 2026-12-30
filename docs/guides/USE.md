# Use Sisyphus: install, first task, first screen, undo

This guide is for a person who wants to use the harness on a project, not to change it. The developer guide is
[CONTRIBUTE.md](CONTRIBUTE.md). The same guide in Greek, in plain words, is [GREEK.md](GREEK.md). Every command has its place in
[the command line](CLI.md).

## 1. Install the base

No release is published yet, so you install Sisyphus from a clone of the repository, and everything stays inside that folder. Whoever has the
files of a release goes to [INSTALL.md](INSTALL.md) instead. The base needs
Rust 1.95 or newer ([source](../../Cargo.toml)), Node 26 and pnpm 12 ([source](../../package.json)), Python 3.12
([source](../../pyproject.toml)), uv and git. It gives you the terminal, the page in the browser, the kernel, the demo, and the way to a
model server on this computer.

All tests ran on macOS on Apple silicon. Linux is prepared, and nobody has run it there yet. Windows does not work yet.

Fetch the repository with `git clone` and its address, and go into its folder with `cd`. The next lines belong there.

<!-- check: reason the first command downloads the pinned packages, and the build takes minutes; docs/guides/check/fresh_clone.py does it in a new clone -->
```bash
scripts/setup.sh
(source scripts/env.sh && cargo build --locked --release --workspace)
(source scripts/env.sh && pnpm --filter @harness/web build)
```

The first command downloads the packages, in the versions that the repository names. The second one builds the kernel. That is the small program
that keeps your data and asks before something happens. The third one builds the page that `sisyphus web` opens. After these commands the program needs the network only for a model that is not on
this computer. The caches of the tools stay in the folder `.cache` of the clone ([source](../../scripts/env.sh)).

> **Keep the word `--release` and the brackets.** A kernel that is built without `--release` is for tests: it forgets every key when it
> ends ([source](../../crates/harness-kernel/src/secret_place.rs)). `scripts/env.sh` chooses that test kernel for its terminal, and the
> brackets keep it out of yours.

The command `sisyphus` is not on your path yet. This line gives it to this terminal. In a new terminal, write it again, or put it into the
start file of your shell with the whole path of the clone in place of `$PWD`.

<!-- check: run at=checkout -->
```bash
alias sisyphus="node $PWD/packages/cli/src/bin.ts"
sisyphus --version
```

<!-- check: shows -->
```text
sisyphus 0.1.0
```

## 2. Extras

You need none of these for the first run. Add each one when you want it.

- **A model on this computer.** `sisyphus models find` looks for a model server that runs here, for example Ollama. Start that server yourself:
  the harness does not start it. Then choose one of the models that you see, with `sisyphus models use PROVIDER/NAME`.
- **A model of a provider.** `sisyphus models add` sets it up, and `sisyphus key set` keeps your key. The file of the models has only the
  name of the key, never the key itself. [PROVIDERS.md](PROVIDERS.md) goes through it step by step.
- **The page in the browser.** `sisyphus web` opens it at `http://127.0.0.1:7420`, for this computer only ([STUDIO.md](STUDIO.md)).
- **Voice** is a program of its own, and needs speech models that you bring ([VOICE.md](VOICE.md)).
- **Work without you.** `sisyphus daemon start` starts a program that stays on: it begins your [jobs](CRON.md) at their time, does the nightly work,
  and keeps the WhatsApp channel open. `sisyphus away on` keeps the computer awake meanwhile. Nothing starts either of them for you
  ([AWAY.md](AWAY.md)).
- **WhatsApp** gives it work from your own chat, and brings its questions to you. It needs a library that you install yourself, and nobody has tried
  it with a real account yet ([WHATSAPP.md](WHATSAPP.md)).
- **Other places to work:** a container or another computer for commands ([BACKENDS.md](BACKENDS.md)), a browser for a run
  ([BROWSER.md](BROWSER.md)), and your editor ([ACP.md](ACP.md)). Each is off until you switch it on.
- **An app for macOS** puts the page into a window of its own. You build it yourself ([DESKTOP.md](DESKTOP.md)).
- **Other programs and webhooks** can give work through a local door that is closed until you open it ([GATEWAYS.md](GATEWAYS.md)).
- **Search by meaning** in your notes needs an embedding model, which turns words into numbers, on this computer. Without one the notes are searched
  by their words ([MEMORY.md](MEMORY.md)).
- **Trials of the harness** compare two ways of working ([ARENA.md](ARENA.md)).

<!-- check: help the first asks the model servers of this computer, the second needs one of them, and the last serves a page until you stop it -->
```bash
sisyphus models find
sisyphus models use ollama/NAME
sisyphus web
```

## 3. Check the computer

`doctor` looks and changes nothing. It sends no key and starts no model. It says what works here, what is missing, and the next step
([source](../../packages/cli/src/doctor/checks.ts)). It also names the folder in which your data will lie.

<!-- check: run -->
```bash
sisyphus doctor
```

<!-- check: shows -->
```text
✓ Kernel            harness-kernel 0.1.0, starts with the first run
✓ App folder        …
✓ Learning          off until you switch it on
```

`✓` works. `!` works too, and could be better. `✗` is missing, and the line below it says what to do. The last line says whether you can begin.

## 4. A first task without risk

`demo --offline` plays a whole task on small projects that are made for it. It needs no model, no account and no network. Your files, your
settings and your keys are neither read nor changed: the demo works in a temporary folder and takes it away at the end
([source](../../packages/cli/src/demo/scene.ts)).

**It is a recording.** Recorded answers stand in the place of a model, and the first line says so. The commands, the kernel, the sandbox, the files and the
tests are real. So it shows how the program works, and not how good a model is.

<!-- check: run timeout=600 -->
```bash
sisyphus demo --offline
```

These are some of its lines. The person asks in Greek for a repair, and two projects have the name that the person says:

<!-- check: shows -->
```text
REPLAY, not a real model: recorded answers stand in the place of a model. …
~ $ sisyphus run "Διόρθωσε το pagination στο notes-api."
This names 2 projects here:
Nothing was read or changed. …
· edit src/paginate.js
✓ succeeded
Network  nothing tried to leave this computer
✓ The demo passed
```

## 5. Your first task

Your own task needs a model. Choose one first ("Extras" above). Then go into the folder of your project with `cd`, in the same terminal, and say
the task in your own words. For a first look use the mode `plan`, which changes nothing. When `doctor` has said that the commands of a run do
not find Node or another program, open its folder for them with `sisyphus sandbox open`.

<!-- check: help both need a model -->
```bash
sisyphus run --mode plan "Explain what this project does"
sisyphus run "Fix the failing test in src/dates"
```

| Mode | What it may do |
|---|---|
| `ask` | It asks before each change. You get this one when you name none |
| `plan` | It reads, changes nothing, and gives you a plan |
| `accept-edits` | It changes files inside the task without asking. A command that is not harmless still asks |
| `worktree` | It works in a copy of its own, on a branch of its own |

If your project has no tests, name a check with `--check "npm test"`. Without a check nobody knows whether the work is right, and the harness
says so.

## 6. Read the first screen

`sisyphus` alone opens the interface. Its first screen answers four questions:

| Line | What it answers |
|---|---|
| `project` | Which project and which branch you are in, and whether files have open changes |
| `may` | What the harness may do: whether it asks, which files, which model and where it runs, and the limits |
| `now` | What it does, or what it waits for: a model, your answer to a question, a task that was cut off |
| `last` | How the last task ended, and what proves it: its checks, and the command that shows them |

Beside them stand the signs of life: the kernel and its seal, the model, the parts of the project, the plugins in use with your jobs and the next
of them, and the lasting program (`daemon`) with the channel. A yellow line there names what waits for something that does not run.

`sisyphus run` says the same in one line before it begins: the project, the branch, the mode, what may change, and the limits of turns, tokens,
money and time. Then you see each step with its name. At the end you see each check with its result, the time, the tokens and the
cost.

`sisyphus review last` shows what the last task has changed, and `sisyphus explain last` why it went as it did.

## 7. Undo

There are two kinds of undo.

**What a task did to your files.** `sisyphus rewind last` brings back the files that the last task changed. It names them first and asks. A
change that somebody else made afterwards stays, and is named. A file that git ignores comes back when a tool or a command has named it, and not when a test or a script wrote it by itself ([the table](CLI.md#bring-back-what-the-harness-changed)).

**What the harness changed in itself**, such as a rule that it has learned. `sisyphus undo last` takes back the newest of these changes. Later
changes that stand on it go with it, and you see them first. `sisyphus restore --last-good` goes back to the last state that was good. Files that
you have edited by hand are named and stay as they are. None of this needs a model.

<!-- check: help there is no task and no change in a new home, so there is nothing to take back -->
```bash
sisyphus rewind last
sisyphus undo last
```

<!-- check: run -->
```bash
sisyphus restore --last-good
```

At the beginning there is nothing to go back to, and it says so:

<!-- check: shows -->
```text
There is no good state yet. The first change writes it down.
```

## 8. Where things are

**Your data** is in the folder `.sisyphus` in your home folder: conversations, notes, settings and what was learned. The variable `APP_HOME`
names another folder. Nothing of it is in the clone, and nothing of it is sent away by itself. What goes to other computers, and when, is a
list that is made from the code: [NETWORK.md](../NETWORK.md).

**Your keys** go to the kernel and do not come back: no command, no page and no model can read one. `sisyphus key status NAME` says only
whether there is a key with that name. They are kept in the keychain of macOS, or in the Secret Service of Linux
([source](../../crates/harness-trust/src/secrets/store.rs)). No automatic test uses the real keychain, so you are among the first who do. On a
computer that has neither, the harness refuses to keep a key. An encrypted file can take that place, and today you have to start the
kernel by hand for it, with `--secret-store vault`. A key never belongs into a file of a project or of this repository. A check looks for keys in
the files of the repository before every commit ([source](../../scripts/scan_private.py)).
The kernel takes every stored key out of what a model says and reads, so it reads all of them during a task. While the keychain is locked, a task
ends, also with a model on your computer. It says so: unlock the keychain (`security unlock-keychain`) and go on with `sisyphus resume RUN`, with the ID that it names.

**Changes of the program itself** are written as a folder with a patch, and nothing of them is used until you merge it. `.venv/bin/python -m harness_evolve core`,
started from a checkout, makes such a folder ([CORE-CHANGES](CORE-CHANGES.md)). What you accept lives in your own clone, on a branch of its own, the overlay branch, and a new release comes
under it (`sisyphus overlay`, [OVERLAY](OVERLAY.md)). Such a change goes to the public project only when you start it: `sisyphus overlay export` writes a folder that you can send. An
automatic scan reads everything first, and there is no folder when it finds a personal path, a name or a secret.

## 9. A newer state, and taking it away

**A newer state of the clone.** Copy the folder `.sisyphus` first, while no task works. Then bring the clone up to date with git, and give the two lines of
[chapter 1](#1-install-the-base) again. When the data gets a new form, the kernel first copies its database into `state/backups` of that folder. A program that is
older than the data refuses to open it, changes nothing, and says so: use the newer one again, or go back to the copy in `state/backups`
([source](../../crates/harness-ledger/src/migrate.rs)). To go back with everything, take the older clone and the copy of the folder. Nobody has tried this with the data of a real person yet.

**One conversation cannot be deleted by itself yet.** `sessions archive` takes it out of the lists, and it stays in the record. Only the steps below
take it away, together with everything else. So give the harness nothing that must not stay on this computer.

**Taking it away.** A release has an uninstaller, and it keeps your data ([INSTALL](INSTALL.md)). For a clone, or to remove the data too, these steps are
yours, in this order:

1. `sisyphus daemon stop`, when you have started the lasting program. End the tasks and the page that still work.
2. `sisyphus key delete NAME` for each key that you gave it. They lie in the keychain, so they stay when you delete a folder.
3. Delete the folder `.sisyphus` in your home folder, and the clone.
4. Two things are still there. One is a key that the program has made for itself, for its marks on your approvals
   ([source](../../crates/harness-trust/src/approvals/seal.rs)). No command deletes it. On macOS it is in the login keychain under the name
   `dev.localhost.sisyphus`. The other one is the copy of each task that worked in the mode `worktree`: a folder beside your project with `-sisyphus` at the
   end of its name, and a branch that begins with `sisyphus/` ([source](../../packages/cli/src/work/copy.ts)).

## Releases

A release is built from a checkout. It is not signed, and none is published yet. How to build it, install it, upgrade it, go back and
uninstall it is in [INSTALL](INSTALL.md). Never start a script that calls itself a release straight from the network.

## What does not exist yet

<!-- What stands here is compared with the program by docs/guides/check/tests/test_today.py. -->

- Not built: a public list of plugins.
- A seal of the protected core. Until it is there, nothing that the harness proposes comes into use without your yes.
- A measured result with a real model. The tests use recorded or played answers. One model on one computer has done
  [a few small tasks by hand](PROVIDERS.md#a-server-on-this-computer-that-wants-a-key), and that is no measurement.
