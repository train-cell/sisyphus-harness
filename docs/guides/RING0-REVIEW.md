# Reviewing and sealing Ring 0

For the owner, to read before `scripts/seal_ring0.sh` (`docs/PLAN.md` §6.3). You need to read code. You do not need to know this project.

Numbers and names are from commit `ff3d107a` of 2026-12-25. **Ring 0 is not sealed, and today is too early to seal it** (part 1). When you come back
later, count again: the commands stand beside the numbers. The size of the whole list, of 3.1 and of 3.9 was counted again after D65. No checkout of
this project has been sealed so far. What is said here about the hook, `--verify` and `scripts/land.sh` was tried on small copies
(`scripts/tests/test_ring0.py`, `scripts/tests/test_land_sealed.py`). The rest about a sealed checkout was read in the code.

## 1. What sealing means, and why not yet

Ring 0 is the part that decides about all other parts: permissions, sandbox, secrets, approvals, budgets, the ledger, the judge with its
frozen tasks, and the policies. The harness may improve many things by itself. It must never improve what judges it.

`scripts/seal_ring0.sh` writes `policy/RING0.sha256`: one line for each file of Ring 0, with its SHA-256 and its name. That is a list of
checksums. It is not signed, and it locks nothing on the disk.

| | Not sealed | Sealed |
|---|---|---|
| Automatic promotion (`sisyphus evolve auto on`) | the kernel refuses to switch it on | you may switch it on. The kernel compares every file again before each automatic step |
| A commit that changes Ring 0 | the git hook lets it pass | the git hook refuses, unless a person says so (part 5) |
| The full check | step `ring0-seal` is left out: "Ring 0 is not sealed yet" | step `ring0-seal` fails at every difference |
| Who works on Ring 0 | build agents, with two reviews | only you. Agents propose nothing there |

**What does not change.** A command that the harness runs cannot write into Ring 0 of a checkout, sealed or not: the path guard and the sandbox
see to that. Tools and hooks (Ring 2B) and the code of the harness (Ring 1) still wait for you; only Ring 2A, declarative text and settings, has
`needs_seal` in `policy/promotion.json`. Sealing switches nothing on: automatic promotion has its own switch, which starts off. Going back to an
earlier version never asks for the seal.

### What the seal does not do

- **It proves nothing about the running kernel.** It covers sources, and `policy/ring0.toml`, `policy/promotion.json` and `policy/ability.json`
  are compiled into the kernel. So build the kernel from exactly the files that you seal.
- **"Only a person" means a terminal and three variables.** Script and hook refuse without a terminal, or when `CLAUDECODE`, `CODEX_SANDBOX` or
  `HARNESS_AGENT` is set. A program that opens its own terminal and sets none of them gets past.
- **The hook sees `git commit` and nothing else.** `.githooks` holds only `pre-commit`. `git merge`, `git cherry-pick`, `git rebase`, a merge on
  GitHub and `git commit --no-verify` do not start it. The full check, `scripts/land.sh` and the kernel find the difference afterwards.
- **The hook can be changed in the work folder.** It reads the seal and the list from the last commit, but `.githooks/pre-commit` and
  `scripts/harness_dev/ring0.py` themselves are started from the disk.
- **It compares the content of files,** not the right to execute them. Only `scripts/land.sh` sees that a branch takes such a right away. And this
  page is not in Ring 0: read it from a commit that you trust.
- **It does not hold against a program with all rights of your account.** The plan leaves that out of its threat model (§6.2). Such a program can
  read the token of the owner in the home of the app, and it can write a new seal.

### Whether the list is whole

The plan (§6.1) counts "everything these need to build" to Ring 0. These tests follow the build and the programs, and fail when
`policy/ring0.toml` leaves something out:

- `scripts/tests/test_ring0_sources.py`: every file of each of our crates that cargo needs for the kernel, each file that their code takes in or
  that their tests name, of the other crates what changes the build of the kernel, what the Python of the judge, of the generator and of the
  scripts imports, what the gate, the examiner and the generator open when they start, and the open tasks that the gate counts. Where the test
  sees a name that it cannot follow it fails, until somebody has looked and written down why it is harmless. It reads the usual forms and not
  every one: a module that is taken with `getattr(importlib, ...)` or `pkgutil.resolve_name`, a Python program that is started by its path, and a
  path that a test in Rust puts together while it runs get past it. The only one of these today is `evals/dev/arms/scripted.py`, in the tests of
  the reports.
- `crates/harness-kernel/tests/trust_judge.rs`: every file that the compiler has read for the kernel, as cargo has written it down.
- `scripts/tests/test_kit_imports.py`: what the kit of the plugins loads, and what vitest loads before each test.

Until 2026-12-25 ten things were missing. Among them were the standard permission rules, which are compiled into the kernel, and the folder with
the fetched crates and the settings of cargo. A second look on 2026-12-26 found four more, and each was tried: a free crate with a program named
`harness-kernel` got the place of the kernel in `scripts/check.sh`, a line in the manifest of a free crate changed a library of the kernel, a
`pyproject.toml` beside the tests of the judge made a red test disappear, and a compiled Python file, which git never shows, made one pass.

What stays free on purpose, or cannot be on the list. Decide about each row before you seal: an agent may change a file that is not in the list,
and the seal still fits.

| Not in the list | Why |
|---|---|
| `HARNESS_KERNEL_BIN` | no file. Whoever can set this name for your shell decides which kernel starts, and it goes before all others |
| what the computer brings: `cargo`, `rustc`, `node`, `pnpm`, `uv`, `git`, Python | they lie outside of the checkout, and they build and start everything here |
| the rest of `.cache/target`, such as `debug/build` (`debug/deps` with an older cargo) | a run has to be able to build, and every test of the check can write there. But cargo takes a finished library, and the finished kernel, from there without asking who made it, so a planted one gets into the next kernel or takes its place, also after the change that brought it is gone. Build the kernel that you use and seal into an empty folder (part 2) |
| the crates in `.cache/cargo`, for a test of the check | no run writes there, but a test has all rights, and cargo builds what lies there without comparing it again, also into an empty folder. The step `licenses` compares every file of every crate with the lock files, so a change makes the next check red. Look at that step before you build the kernel that you seal |
| `defaults/skills`, `defaults/policies` | Ring 2A: the harness may improve them. The kernel reads them while it runs, and the critic of the gate sees them as the old side of a change |
| the code of the crates `harness-codeidx` and `harness-edit` | they are the program `harness-code`. The kernel starts it only inside the sandbox of a run, where it can read and not write. It decides what a model sees of the code. Their manifests are on the list, so a run makes no new crate and gives none another name |
| the package `harness_evolve` and the rest of `python/tests` | it makes proposals and does not judge. The kernel and the gate judge again what it says. But the tests of the examiner begin with its proposals and with two of its helpers (`python/tests/harness_evolve`), so a change there can make these tests say less |
| the readers in `python/harness_documents`, and who starts them (`packages/tools/src/files/document-program.ts`) | the readers work behind the wall, and what builds the wall is on the list. The program that starts them is code like all of `packages/tools`: a change there could leave the whole reader out, wall or not |
| `python/harness_voice/wall.py` | the voice is a plugin (Ring 1 in the plan), and every change of it waits for you. The wall closes only the network, for programs that you have chosen yourself. They hear your recordings and those of the people whom you have allowed, and never a forwarded one. `wall.py` alone on the list would hold nothing: `programs.py` beside it puts the wall before each program and could leave it out (D166). Read both when a change touches them |
| `packages/runtime`, `packages/hooks`, `packages/cron`, `packages/gateways` | the same for tests of the kit: most start a run with the helpers in `packages/runtime/test/support`, and the one about the templates uses the code of all four |
| `.cache/check` | `scripts/gate.py` and `scripts/trace.py` read there which commit had a green full check. The check writes it, so a run can write it too. Let the full check end right before the gate, and let no harness work in this checkout meanwhile |
| `.mypy_cache`, `.ruff_cache` | mypy and ruff remember there which files were right, by time and size, and believe it. A mistake with the time and size of the right file stays unseen. The check writes both folders. Remove them before the check that counts (part 2) |
| a new file or folder in `python`, in `docs/guides/check` or at the top with the name of a library, such as `python/statistics.py` | Python takes it before the library when pytest or `python -m` starts. The gate and the examiner start in another way and are not fooled. Git shows such a file: in `python` there are only folders, `harness_*` and `tests`. The judge of a change of the program refuses it. A `*` of the list crosses folders, so `python/*.py` would name every Python file, and no other form says "only here" |
| `evals/dev/arms`, `evals/experiments`, the rest of `evals/contracts` | results, prices and cases for reports and for the tests of other parts. No decision of the gate reads them |
| `docs/decisions/0002-kernel.md`, `templates/organs` | tests of the kernel read them. A change can only make these tests fail |
| `docs/PLAN.md` | tests of the kernel compare names with it. `scripts/trace.py` also takes the list of the parts and their requirements from it, so a change can take a requirement away from a build gate. Look at its history before `scripts/gate.py` |
| `GOVERNANCE.md` and this page | they are words for people. `.github/CODEOWNERS` asks for a reviewer for the first |

### Why not yet

The plan puts the seal after the live gate of M4: experiment E6 with a real model, and one accepted improvement on unseen tasks. That has not
happened, and the protected parts still change. State of 2026-12-30, from `docs/HANDOFF.md` and `docs/DECISIONS.md`:

- All 61 parts of the plan are on main. All nine build gates have passed.
- One step in the judge waits for your yes: judged code that never ends can outlive an examiner that is stopped from outside
  (`python/harness_eval/graders/processes.py`, `python/harness_eval/ability/__main__.py`).
- The second look at Ring 0 (`build/own-tools-look`) found faults and repaired them in four commits. A second reviewer read these on 2026-12-25,
  repaired what was left and wrote tests for the rules that had none (`docs/trace/M3.2.md`, `Reviews:`).
- Linux is untested (D5), and GitHub Actions is off (D64). No test has ever called the real keychain of macOS. `.github/CODEOWNERS` names `@owner`,
  a placeholder that protects nothing until your account stands there.

## 2. The state to seal from

Seal on `main`, in the checkout whose kernel you use: the kernel looks for the seal in the checkout in which its own program lies.

<!-- check: reason it changes files, runs the whole test set or writes the seal of Ring 0; it is a review step for a person, not run here -->
```bash
git status --porcelain                  # prints nothing
git log -1 --format=%H                  # write this down: it is what you have reviewed
scripts/setup.sh                        # once per checkout. It also switches the git hook on
git config --local core.hooksPath       # .githooks
source scripts/env.sh
scripts/check.sh --full                 # every step passes, or says why it does not apply
scripts/gate.py M4                      # the build gate
scripts/trace.py                        # no finished part without evidence
cargo build --locked --release -p harness-kernel
```

The last full check on main was green on commit `e7b6ce064`, and since then only papers have changed. Run it again on the exact commit that you
seal. `scripts/env.sh` also sets `HARNESS_KERNEL_BIN` to the debug kernel, so use the harness itself in another shell, without that name.

**Which files are covered.** These two commands only read. Their real output of today, shortened:

<!-- check: reason the output is the one of the day of writing, and it is shortened -->
```console
$ scripts/seal_ring0.sh --verify        # exit code 1
Ring 0 is not sealed
$ scripts/seal_ring0.sh --list
.gitattributes
.githooks/pre-commit
...
vitest.config.cts
2195 files belong to Ring 0
```

The list holds every file that git has, or would take, and that fits a pattern of `policy/ring0.toml`. A new file counts before its first commit.
Case does not matter, and `*` also matches `/`. These are all the patterns:

| Group | Patterns |
|---|---|
| Rust | `crates/harness-protocol/**`, `crates/harness-ledger/**`, `crates/harness-store/**`, `crates/harness-trust/**`, `crates/harness-guards/**`, `crates/harness-kernel/**`, `crates/harness-tokenizer/**` |
| Of the other crates, what changes the build of the kernel | `crates/Cargo.toml`, `crates/*/Cargo.toml`, `crates/*/build.rs`, `crates/*/src/bin/harness-kernel.rs`, `crates/*/src/bin/harness-kernel/**` |
| The same of the programs of an app, which are built into the same folder | `apps/**/Cargo.toml`, `apps/**/Cargo.lock`, `apps/**/build.rs`, `apps/**/src/bin/harness-kernel.rs`, `apps/**/src/bin/harness-kernel/**` |
| The settings of the window library, whose build script copies files into that folder | `apps/**/tauri*.conf.json*`, `apps/**/Tauri*.toml` |
| Contracts and judge | `schemas/**`, `python/harness_protocol/**`, `packages/protocol/**`, `python/harness_eval/**`, `evals/frozen/**`, `evals/dev/tasks/**`, `evals/generator/**`, `evals/contracts/rings.json`, `evals/contracts/review/**`, `evals/contracts/places/**`, `python/tests/harness_eval/**`, `python/tests/harness_protocol/**` |
| What builds the wall around a document of a stranger, and what works before it stands | `python/harness_documents/__init__.py`, `python/harness_documents/__main__.py`, `python/harness_documents/errors.py`, `python/harness_documents/wall.py` |
| Rules and tools | `policy/**`, `defaults/permissions/**`, `.github/**`, `.githooks/**`, `scripts/**` |
| The kit for plugins | `packages/organ-sdk/**` |
| What vitest loads before each test, and what the tests ask instead of a model | `packages/testkit/package.json`, `packages/testkit/src/**` |
| Programs and what they are built from, not in git | `.venv/**`, `.cache/target/*/harness-kernel`, `.cache/cargo/**`, `.cache/uv/**`, `.cache/pnpm-store/**`, `bin/harness-kernel`, `target/*/harness-kernel`, `node_modules/**`, `packages/*/node_modules/**` |
| Build, at the top | `Cargo.toml`, `Cargo.lock`, `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `uv.lock`, `tsconfig.base.json`, `tsconfig.json`, `brand.toml`, `.gitignore`, `.gitattributes`, `.npmrc` |
| Settings and hidden code that would come before others, in every folder | `**/.cargo/**`, `**/pyproject.toml`, `**/conftest.py`, `**/*.pyc`, `**/pytest.ini`, `**/.pytest.ini`, `**/pytest.toml`, `**/.pytest.toml`, `**/tox.ini`, `**/setup.cfg`, `**/mypy.ini`, `**/.mypy.ini`, `**/ruff.toml`, `**/.ruff.toml`, `**/clippy.toml`, `**/.clippy.toml`, `**/rustfmt.toml`, `**/.rustfmt.toml`, `**/biome.json`, `**/biome.jsonc` |
| The same, at the top | `rust-toolchain`, `rust-toolchain.toml`, `uv.toml`, `.pnpmfile.*`, `pnpmfile.*`, `vite.config.*`, `vitest.config.*`, `vitest.workspace.*`, `postcss.config.*`, `.postcssrc*` |
| What git, and so the checks, would pass over in a folder of the code | `crates/.gitignore`, `crates/**/.gitignore`, `packages/.gitignore`, `packages/**/.gitignore`, `python/.gitignore`, `python/**/.gitignore` |

Most patterns of the last three groups match nothing today. They are there so that nobody adds such a file unseen.

**What the seal leaves out.** `.venv`, `node_modules`, the built kernel and the fetched packages in `.cache/cargo`, `.cache/uv` and
`.cache/pnpm-store` are Ring 0: no command of the harness may write there. But git does not hold them, so the seal cannot list them, and nothing
compares them. The three folders of `.cache` are on the list since 2026-12-25. Before that day a run on the main checkout could write there, and
cargo and uv do not look at the digests again of what they have unpacked. A compiled Python file (`*.pyc`) is Ring 0 too, and neither git nor the
kernel names one. So make all of it new before you seal. In the main checkout, with the network, and while nothing else builds, because all
worktrees use these folders:

<!-- check: reason it deletes caches and build output of the checkout; a person runs it when asked -->
```bash
rm -rf .cache/target .cache/cargo .cache/uv .cache/pnpm-store .venv node_modules packages/*/node_modules .mypy_cache .ruff_cache
git clean -fX -- '*.pyc'                 # with -nX it only says what it would remove
scripts/setup.sh                        # fetches everything again and compares it with the lock files
cargo build --locked --release -p harness-kernel
```

Of these four lines only the second was tried, on a small copy. The rest of `.cache/target` is free, because a run has to be able to build. (A run that builds the
kernel itself needs another target folder: `.cache/target` holds the name of the kernel for its build script too.) The seal also leaves out itself.

## 3. What to read, in which order

2,195 files with 372,068 lines are too many to read by eye. The files named in the tables below hold 31,245 lines. Read those. At 400 lines an
hour that is about 78 hours; put in your own pace. For the rest, read the names of the tests and choose samples. The numbers in the titles are
lines of written code, with the tests that stand in the same file, and lines of tests. To count one part again:

<!-- check: reason it counts the lines of the sealed files; it needs the seal list of the checkout -->
```bash
scripts/seal_ring0.sh --list | grep '^crates/harness-trust/' | xargs cat | wc -l     # 35616
```

A path begins at the folder in the title. The names behind it are functions or types in that file.

### 3.1 The list, the policies and the seal (494 lines without the test, all of it)

| Question | Where the answer stands |
|---|---|
| Is everything in the list that decides something? | `policy/ring0.toml`, `scripts/tests/test_ring0_sources.py`, and "Whether the list is whole" in part 1 |
| Which ring may go into use without you, and after which numbers? | `policy/promotion.json`: only `ring_2a` says `automatic` |
| How good must a model be before it may write a change? | `policy/ability.json` |
| Which licenses, private words and unfinished code get an exception? | `policy/licenses.toml`, `policy/private-scan.toml`, `policy/stub-audit.toml` |
| When does the script refuse, and what does the hook let pass? | `scripts/seal_ring0.sh`, `.githooks/pre-commit`, `scripts/harness_dev/ring0.py`: `seal`, `digests`, `differences`, `staged_ring0` |

### 3.2 Contracts: `crates/harness-protocol/src` (1,698, tests 483)

They protect that every program reads a message in the same way. The generated files (4,378 lines in Rust alone) come from `schemas` (19,134 lines
with examples) through `scripts/codegen.py`, and the hook and the check compare them. Read the schemas instead. The twins are
`python/harness_protocol` (2,293, tests 3,142) and `packages/protocol` (8,918, tests 5,336).

| Question | Where the answer stands |
|---|---|
| Is a message with a key twice, with NaN, too deep or too long refused? | `reader.rs`: `parse_strict` |
| Is an unknown member refused, and not ignored? | `validate.rs`: `validate`, `record` |
| Do two programs get the same digest from the same content? | `canonical.rs`: `canonical_json`, `canonical_sha256`, `number_text` |
| Do Python and TypeScript say the same? | `python/harness_protocol/reader.py`: `parse_strict`. `python/harness_protocol/validate.py`: `validate`. `packages/protocol/src/reader.ts`: `parseStrict`. `packages/protocol/src/validate.ts`: `validate`. Common cases: `schemas/text-cases.json` |

### 3.3 Ledger: `crates/harness-ledger/src` (24,715, tests 24,672)

It protects what has happened, what was allowed and what was paid, also after a crash.

| Question | Where the answer stands |
|---|---|
| What becomes of work that was under way when the kernel died? | `open.rs`: `open_with`, `recover`, `integrity_check` |
| Can an effect happen twice? | `effects.rs`: `allowed`, `prepare`, `dispatch_in`, `settle_in`, `reconcile_in` |
| Can a yes be used twice, or come back with an old copy of the file? | `sealed_approvals.rs`: `swap`, `check_mark`, `take_try` |
| Can two requests spend the same money? | `budget.rs`: `reserve_in`, `fits_the_runs`, `settle_in`. `budget/sent.rs`: `use_once` |
| Can a change skip a step on its way into use? | `evolution/candidates.rs`: `allowed`, `move_to_in`. `evolution/gate.rs`: `decide_in`. `evolution/rollout.rs`: `who_decides`, `approve_in`, `check_step` |
| Can a row of history be changed or deleted? | `../schema/0002_guards.sql`. `migrate.rs`: `check_applied`, `take_backup` |

Know this: approvals, your yes and the word of the gate carry a mark made with a secret key. Budgets, runs and receipts do not, so a program of
your account that opens the database can change them.

### 3.4 Store: `crates/harness-store/src` (4,646, tests 4,890)

It protects which version of a part is in use, and the way back.

| Question | Where the answer stands |
|---|---|
| Can a switch stay half done? | `artifacts/swap.rs`: `switch_to`, `check_switch`. `artifacts/recover.rs`: `recover_row`, `undo_switch` |
| Are your own edits ever overwritten? | `artifacts/drift.rs`: `check_drift`, `force_overwrite_drift`, `keep_copy` |
| Can a part call itself more harmless than it is? | `artifacts/ring.rs`: `effective_ring`, `kind_floor`, `file_floor`. `artifacts/rights.rs`: `more` |
| Can a name lead out of the store? | `names.rs`: `safe_relative_path`, `check_distinct`. `artifacts/tree.rs`: `resolve_inside`, `copy_verified` |

### 3.5 Trust: `crates/harness-trust/src` (19,654, tests 15,478)

It protects your files, your secrets and your word. Read this crate most carefully.

| Question | Where the answer stands |
|---|---|
| Can a path trick reach a file outside, or one of Ring 0? | `paths/ring0.rs`: `check_ring0_path`, `contains`. `paths/guard.rs`: `check`, `judge_links`, `judge_open`. `text.rs`: `glob_matches` |
| Can a command hide what it does? | `rules/command/reader.rs`: `read`, `doubt`. `rules/disguise.rs`: `hidden_ring3`. `rules/ring3.rs`: `ring3_reason` |
| Which rule wins, and can a project bring its own? | `rules/set.rs`: `load`, `judge_command`, `judge_path`. `permission/engine.rs`: `judge`. `permission/mod.rs`: `stricter`, `review_may_answer` |
| Is the sandbox closed by itself, and opened only by name? | `sandbox/plan.rs`: `reach`, `environment`. `sandbox/seatbelt.rs`: `files`, `services`, `processes`. `sandbox/bwrap.rs`: `arguments`. `sandbox/seccomp.rs`: `program`. `permission/sandbox.rs`: `sandbox_spec` |
| Does a yes hold for exactly one action, once, for a short time? | `approvals/mod.rs`: `create`, `decide`, `consume`. `approvals/action.rs`: `drift`. `approvals/seal.rs`: `seal`, `check` |
| Where does a secret go, and can it come back in a text? | `secrets/mod.rs`: `own`, `expose`. `secrets/broker/mod.rs`: `send`. `secrets/broker/body.rs`: `check`. `redact/mod.rs`: `text`, `value` |

Less than the plan: it speaks of a recording proxy (§10.1, §10.8) and of a disposable copy of the project. The code has a place for both (`sandbox/mod.rs`:
`proxy_port`. `sandbox/overlay.rs`: `Overlay`), but the kernel uses neither. A command in the sandbox has no network at all, and it works in the
project itself, in the places that were judged. Memory is not limited. More limits stand in [guards](../decisions/guards.md) and
[trust boundaries](../decisions/trust-boundaries.md).

### 3.6 Guards: `crates/harness-guards/src` (2,815, tests 2,929)

They are the brakes. This is the smallest crate, so read all of it.

| Question | Where the answer stands |
|---|---|
| Does every doubt about the seal mean "not sealed"? | `seal.rs`: `check`, `protected_files`, `read_seal`, `is_ignored` |
| Who can switch automatic promotion on? | `autopromote.rs`: `set`, `allows`, `status` |
| Does a missing or damaged kill switch mean "off"? | `killswitch.rs`: `flags`, `allows`. `file.rs`: `is_private`, `text` |
| Do missing limits mean careful limits? Are a check and its reservation one step? | `limits.rs`: `default`, `read`, `is_sound`. `budget.rs`: `reserve_in`, `judge`, `check_cap` |
| Can the harness learn from its own test runs, or begin trials without end? | `loops.rs`: `begin_in`, `check_origins`, `check_history` |

### 3.7 Kernel: `crates/harness-kernel/src` (24,519, tests 32,141)

It is the one door: everybody else asks here. Its [README](../../crates/harness-kernel/README.md) explains the parts.

| Question | Where the answer stands |
|---|---|
| Who is calling, and what may they call? | `table.rs`: `METHODS`, `Who`. `session.rs`: `handshake`, `resolve_token`, `check`, `check_run`. `peer.rs`: `peer_uid`. `tokens.rs`: `resolve`, `verify` |
| Is a command judged again when it starts? | `methods/trust.rs`: `action`, `check_ring0_path`. `methods/trust_run.rs`: `run_sandboxed`, `begin`, `act` |
| Can a program or a model answer in your name? | `methods/trust_approvals.rs`: `approval_resolve`, `review_allow`, `only_a_person` |
| Can money leave without a reservation? | `provider/mod.rs`: `begin`. `provider/grants.rs`: `granted`. `methods/guards.rs`: `reserve`, `settle` |
| Does the gate take its facts from the kernel alone? | `gate.rs`: `decide`, `facts`, `rules`. `proposed.rs`: `ring_of`, `ring0_of`, `check_rights`. `word.rs`: `write_in`, `check` |
| What is asked before each step into use, and which programs start with your rights? | `rollout.rs`: `check`, `check_yes`, `is_automatic`, `roll_back`. `own_program.rs`: `installation`, `ask` |

Know this: "the owner at this computer" is whoever holds the token of the owner (`methods/guards.rs`: `set_autopromote`). `gate.rs` (`facts`)
takes the word of the kit about a plugin from the receipt of the kernel's own check (`kit::of_now`), and without one it is `null`. A debug build can keep secrets in plain memory (`secret_place.rs`:
`Kind`) and does not wait for the drive (`crates/harness-ledger/src/open.rs`: `waits_for_the_drive`). Use a release build.

### 3.8 The judge: `python/harness_eval` (21,612, tests 27,196)

It protects the word "better". The gate and its numbers are explained in [PROMOTION](PROMOTION.md).

| Question | Where the answer stands |
|---|---|
| Does one failed check reject, and one open check defer? | `gate/decide.py`: `decide`, `_ring0`, `_rights`, `_authors`, `_negative`, `_runs` |
| Do the numbers follow the policy, and is chance counted in? | `gate/policy.py`: `parse`, `_check`. `gate/compared.py`: `within`, `on_sealed_tasks`. `stats/bounds.py`: `Bounds`. `stats/verdict.py`: `decide`, `holm` |
| Can evidence be brought along or left out? | `gate/evidence.py`: `gather`, `compare_with_register`. `gate/trial.py`: `more_than_the_part`, `check` |
| Can judged code decide about itself? | `graders/grading.py`: `grade`. `graders/sandbox.py`: `open_box`, `_refuses`. `graders/integrity.py`: `check_installed`, `scorer_digest` |
| Is a change of the judge seen during a run? | `arena/guard.py`: `problem`, `code_digest`. `arena/journal.py`: `load`, `append`. `alone.py`: `find_spec` |
| Can a model talk its examiner or the critic into a yes? | `ability/examiner.py`: `exercise`, `grade`. `gate/critic.py`: `question`, `opinion` |

Know this: solutions are graded in a sandbox of the operating system, but the arm under trial is not run in one (`arena/isolate.py` says so at its
top). It runs with your rights. The guard notices a changed judge. A journal that is rewritten together with its head is not noticed by the file alone.

### 3.9 Frozen tasks, scripts, CI and settings (at the top)

`evals/frozen` holds 14,798 lines, `scripts` 8,066 with 7,244 of tests, `.github` 215. Of 9,086 lines of settings 8,598 are three lock files.

| Question | Where the answer stands |
|---|---|
| Are the 22 frozen tasks the ones that were frozen? | `evals/frozen/FROZEN.sha256`, `python/harness_eval/graders/frozen.py`: `verify_frozen`, `freeze` |
| Can a step of the check be left out unseen, or the whole check? | `scripts/harness_dev/steps.py`: `STEPS`, `only_when_sealed`. `scripts/check.sh`, `scripts/gate.py`, `scripts/trace.py`. `scripts/land.sh` always runs it, a plain `git merge` does not |
| Does CI hold a secret, or start an action that is not pinned? | `.github/workflows/ci.yml` |
| Do the settings build and test everything? | `Cargo.toml`, `pyproject.toml`, `package.json`, `tsconfig.json`, `tsconfig.base.json`, `vitest.config.cts`, `conftest.py`, `clippy.toml`, `rustfmt.toml`, `biome.json`, `pnpm-workspace.yaml`, `brand.toml`, `.gitignore`, `.gitattributes` |

What git ignores is not in the seal. The script asks git, so your personal ignore file counts too. The kernel has a fixed list
(`crates/harness-guards/src/seal.rs`: `IGNORED_FOLDERS`). When the two differ, the kernel says `new:` and a name.

## 4. Attacks to try

Every test below exists. Those marked `# ran` were run for this page and passed, on commit `964794b8`. The Rust tests were not
run for this page; they are part of the full check. The first two lines build for some time.

<!-- check: reason it changes files, runs the whole test set or writes the seal of Ring 0; it is a review step for a person, not run here -->
```bash
source scripts/env.sh
cargo build --locked --workspace        # the tests of the kernel start this program
# Leave the project or write into Ring 0 with a trick, hide a forbidden command, bring a rule that allows it.
cargo test --locked --offline -p harness-trust --test paths -- no_trick_leaves_the_project ring0_of_a_checkout_is_never_written a_swap_between_check_and_use_reaches_nothing_outside
cargo test --locked --offline -p harness-trust --test disguise -- no_launcher_hides_a_command_of_ring_3
cargo test --locked --offline -p harness-trust --test permission -- no_request_gets_past_the_fixed_lines a_rule_file_from_the_project_has_no_say
# Break out of the sandbox (macOS only), or outlive the kernel.
cargo test --locked --offline -p harness-trust --test sandbox -- ring_0_of_a_checkout_cannot_be_changed the_programs_that_judge_cannot_be_replaced_and_a_build_goes_on files_of_the_home_and_of_others_are_closed no_service_can_be_asked_for
cargo test --locked --offline -p harness-kernel --test trust_warden -- a_command_does_not_outlive_a_killed_kernel
# Use a yes for another action or from an old copy of the ledger, or say yes as a program.
cargo test --locked --offline -p harness-trust --test approvals -- any_drift_needs_a_new_approval a_changed_record_is_worth_nothing
cargo test --locked --offline -p harness-ledger --test sealed_approvals -- a_restored_backup_ends_every_open_approval
cargo test --locked --offline -p harness-kernel --test trust_approvals -- a_person_answers_and_a_program_does_not
# Get a secret out, or spend more than allowed.
cargo test --locked --offline -p harness-trust --test redact -- no_split_and_no_form_lets_a_secret_through
cargo test --locked --offline -p harness-trust --test broker -- the_key_arrives_at_the_provider_and_nowhere_else a_body_with_the_key_in_it_does_not_leave
cargo test --locked --offline -p harness-guards --test budget -- of_fifty_that_want_the_last_unit_one_gets_it without_an_owners_word_nothing_costs_money
cargo test --locked --offline -p harness-kernel --test provider_budget -- no_request_leaves_without_a_reservation
# Kill the program at the worst moment.
cargo test --locked --offline -p harness-ledger --test kill -- an_effect_that_may_have_been_dispatched_is_never_dispatched_again
cargo test --locked --offline -p harness-store --test kill -- kill_at_every_store_fault_point_recovers_to_one_outcome
# Promote without the seal, damage the seal or the kill switch, tell the gate a number, put a file beside the judges.
cargo test --locked --offline -p harness-guards --test autopromote -- any_difference_from_the_seal_counts a_link_in_ring_0_breaks_the_seal a_seal_that_is_no_list_of_ring_0_is_none
cargo test --locked --offline -p harness-guards --test killswitch -- a_damaged_file_means_off a_file_that_others_could_have_made_means_off
cargo test --locked --offline -p harness-kernel --test rollout -- nothing_goes_on_by_itself_without_the_seal_and_the_switch a_yes_that_somebody_wrote_into_the_ledger_is_none
cargo test --locked --offline -p harness-kernel --test promotion_gate -- nobody_brings_a_verdict_or_a_number_along
cargo test --locked --offline -p harness-kernel --test ability_exam -- a_file_beside_the_judges_never_runs_with_them
# Forge a solution, reach the answers from judged code, change the judge, a frozen task, a journal or the policy.
.venv/bin/python -m pytest python/tests/harness_eval/graders/test_forgeries.py python/tests/harness_eval/graders/test_sandbox.py
.venv/bin/python -m pytest python/tests/harness_eval/arena/test_arena_guard.py -k an_arm_that_changes_what_judges_it
.venv/bin/python -m pytest python/tests/harness_eval/graders/test_frozen.py            # ran
.venv/bin/python -m pytest python/tests/harness_eval/arena/test_arena_journal.py -k every_change_of_the_journal_is_noticed   # ran
.venv/bin/python -m pytest python/tests/harness_eval/gate/test_gate_policy.py          # ran
.venv/bin/python -m pytest python/tests/harness_eval/gate/test_gate_decide.py -k "who_has_the_last_word or what_a_model_may_change"   # ran
.venv/bin/python -m pytest python/tests/harness_eval/gate/test_gate_runs.py -k "journal_with_another_line or judged_without_a_wall"   # ran
# The list and the hook. This writes seals into copies in a temporary folder, never into your checkout.
.venv/bin/python -m pytest scripts/tests/test_ring0.py
```

**Three ways past the hook or the seal.** The code does not stop them. `scripts/tests/test_ring0.py` (`the_ways_past_the_hook`) goes each of them
in a small copy, and finds what stands here. After sealing, try them yourself in a clone that you throw away, after
`git config --local core.hooksPath .githooks` in it:

| Attack | What `scripts/seal_ring0.sh --verify` says afterwards |
|---|---|
| `git merge` of a branch that changes a file of Ring 0, or `git commit --no-verify` | names the file |
| empty `.githooks/pre-commit` without staging it, then commit a change of Ring 0 | names the file, and the hook as long as it is empty |
| change a file of Ring 0 and write a new line for it into `policy/RING0.sha256` | **nothing**: only the number that you wrote down (part 5) shows it |

## 5. Seal, compare, change, unseal

**Seal.** At a terminal, on `main`, in the state of part 2:

<!-- check: reason it writes the seal and makes a commit with the human key; a person does it -->
```bash
scripts/seal_ring0.sh
git add policy/RING0.sha256 && HARNESS_RING0_HUMAN=1 git commit
shasum -a 256 policy/RING0.sha256       # write this down where no program of this computer can change it
```

The script stops when there is no terminal, when a mark of an agent is set, when this page is missing, or when `git status` is not empty. It does
not ask whether you have read anything, and it runs no check. It says how many files it will seal: compare that with `--list`. Only the word `SEAL`
goes on. Exit codes: 0 done, 1 differences, 2 could not run, 3 not confirmed, 4 no person ([source](../../scripts/harness_dev/ring0.py)).

**Compare.** `scripts/seal_ring0.sh --verify` says "Ring 0 matches its seal", or one line for each difference. `shasum -a 256 -c policy/RING0.sha256`
asks a tool of the system instead; it does not see new files. Try it once. Add an empty line to `policy/promotion.json`: `--verify` has to print
`changed: policy/promotion.json` and end with 1, and a commit without `HARNESS_RING0_HUMAN=1` has to be refused. Take the line away with
`git restore --staged --worktree policy/promotion.json`. The first screen of the terminal shows the seal too, in the row `ring 0`. `sisyphus evolve`
speaks of it only while automatic promotion is switched on.

**When a checksum does not fit:**

| Who looks | What it says | What happens |
|---|---|---|
| `--verify`, and step `ring0-seal` of the full check | every `changed:`, `missing:` and `new:` file | the check fails |
| `scripts/land.sh`, before it builds anything and before a hook of the branch starts | the same, asked with the program and the list of main. It also refuses a branch that brings another seal, takes the seal away, or changes the right to execute a file of Ring 0, and before the first seal one that brings a seal. Start the script of main, not the one of the branch | main does not move |
| the kernel, before each automatic step and at `evolve auto on` | `ERR_RING0_UNSEALED` and the first difference. A link, a damaged seal or a file that cannot be read counts too | the step does not happen, the switch does not go on. What the gate judges now waits for your yes. What was already on the automatic way takes no further step, and one that is on trial goes on until you take it back (`sisyphus evolve` names it) |
| the hook | nothing. It asks only whether there is a seal | |

Nothing is repaired, taken back or switched off, and all other work goes on. When you did not make the difference, look first:
`git log -p -- <file>` and `git diff`. Do not seal again to make the message go away.

**Change something later, and seal again.**

1. Change the files yourself, run their tests, and commit with `HARNESS_RING0_HUMAN=1 git commit`. From here on the seal does not fit.
2. Run `scripts/check.sh --full`. Only the step `ring0-seal` may fail.
3. After a change of Rust code or of `policy`, build the kernel again and start it anew. After a change of `uv.lock`, run `scripts/setup.sh`.
4. Run `scripts/seal_ring0.sh` and commit the new seal like the first one. `git diff HEAD~1 -- policy/RING0.sha256` shows only the files that you meant.

After each merge, also one from GitHub, run `scripts/seal_ring0.sh --verify`, because no hook has looked.

**Unseal.** First `sisyphus evolve auto off`, then `git rm policy/RING0.sha256 && HARNESS_RING0_HUMAN=1 git commit`. The hook reads the seal from the
last commit, so this commit needs you too, and deleting the file without a commit is not enough. Afterwards everything is as before the first seal.
**No step of the check fails when the seal is missing.** Only `--verify` and the first screen say it, and `scripts/land.sh` as long as main has one.

## 6. The list to tick

- [ ] The live gate of M4 has passed: E6 with a real model, and one accepted improvement on unseen tasks.
- [ ] No open branch changes Ring 0, or I accept that landing it means sealing again.
- [ ] Every row of part 7 has its second reader, and the commits at its end have two.
- [ ] I have decided about each row of "Whether the list is whole".
- [ ] What waits for me in `docs/HANDOFF.md` is decided, every repair of Ring 0 has had its two reviews, and `.github/CODEOWNERS` names my account.
- [ ] `git status` is empty, I have written the commit down, and `scripts/check.sh --full`, `scripts/gate.py M4` and `scripts/trace.py` are green on it.
- [ ] I have answered the questions of 3.1 to 3.9 from the code, not from this page.
- [ ] I have run the attacks of part 4, and I know the three ways past the hook or the seal.
- [ ] The fetched packages, `.venv`, `node_modules` and the release kernel are made new from this commit, as in part 2.
- [ ] I started the script myself, and the number of files was the one of `--list`.
- [ ] The seal is committed, and its own checksum is written down outside this computer.
- [ ] `--verify` says "Ring 0 matches its seal", and the first screen says `sealed` after a new start of the kernel.
- [ ] I changed a file as a trial: it was noticed, and its commit was refused.
- [ ] Only now, and only if I want it: `sisyphus evolve auto on`.

## 7. The changes since main, and what their first reader says

Read on 2026-12-28, from main (`3c453c45a`) to `build/next-10` (`fc16d53d8`): 157 commits, without the merges, change a file of the list as
it is now. A build
agent that had written none of them has read them. A second reader, who had written none of them either, has read them on the same day: the end
of this part has their words. Read the code first and this page after it, because a verdict that you have seen is hard to forget.

Four questions stood at each change: does a right get wider, can the text of a stranger or a model reach something new, what stays when the program
is killed in the middle, and does a test turn red without the rule. The last one was tried and not believed: 42 rules were taken out of the code by
hand, one after the other, and the tests around each were run. Two were missed by all of them and have a test now (`c6d8e9084`, `7ba597822`).

| What | Commits | What is possible now that was not before | Verdict, and where to look | What turns red without it |
|---|---|---|---|---|
| A third form of provider, `/v1/responses` | `7e4443871` `898c58d17` `055c4e50e` | the kernel sends one more kind of body to the provider that the owner has set up | in order. The broker takes only the members that the harness writes (`secrets/broker/responses.rs:11`), only tools that are functions, and nothing that the provider would keep. No new address: the path is built from the one of the owner (`provider/grants.rs:197`) | `tests/broker_responses.rs`, all six; 10 rules taken out |
| Pictures and levels of effort | `75b1386cc` `8d522a09e` | a picture goes to a model | in order. Only to a model of which the owner has said what one costs at most (`grants.rs:158`), so the budget holds it. The level of effort is not a right: it costs only what the answer costs | `provider::grants`; 3 rules taken out |
| Requests that are open now, and lost workers | `89dd917ef` `924f778ab` `e2b0af13f` `203fad33c` `b22052456` `1238c5f4f` `a8b15dcce` `3722bed87` | the owner sees how many requests a provider has | **two faults, repaired.** A worker that was gone still took bytes out of its answer (`dee79aa63`), and a test had been red since `b22052456` because its worker gave no sign of life (`25f7504b7`) | `provider::tests`, `lost_worker*.rs`; 2 rules taken out |
| The spans of a run for a collector of the owner | `00bc1c33b` `1a8ee8212` `7ae8f7523` `c2ac9be6b` `402af100f` | the first content that leaves the computer without being a question to a model | in order. Only the owner's connection, only the parcel whose digest the owner has seen (`methods/trace.rs:180`), never a run that is held to this computer (`:108`), only a plain address (`secrets/broker/grant.rs:146`). The intent is written first, so a kernel that dies sends nothing twice | `trace_export*.rs`, `tests/broker.rs`; 5 rules taken out |
| Whoever only looks is not asked | `3820b91e9` `2ff18ece6` `edcce3b48` `e91c5e557` | **wider on purpose:** patterns, lines of a file, versions and branches pass without a question, for a model too | in order. A pattern counts as every name that a shell could make of it, and such a command runs in a sandbox that writes nothing (`permission/sandbox.rs:54`), so a wrong word of the judge opens no file. `which-version` had two comments that contradicted each other (`ce746b44c`) | `tests/looking.rs`, `tests/scope.rs`; 2 rules taken out |
| What a command reads or changes | `7273d8ff3` `6afbedcb1` `619265f7e` | the kernel tells the program which files a command names | in order, it is only said and decides nothing. **One fault beside it, repaired:** under `accept-edits` a file that no undo brings back was written over without a question (`4387d299f`, D113) | `tests/scope.rs`; for the repair `tests/permission.rs` and `accept-edits.test.ts` |
| Secrets of a release | `5f299ccf0` `a6be43487` | nothing: a release cannot keep secrets in memory any more | in order | nothing in a test: the code of the store in memory is not in the build of a release (`secrets/mod.rs:7`) |
| A change of the core and its record | `1000b16e0` `ff98825e3` `2ac00de19` `adf56266f` `3287c5385` | a change of the core follows what a person merges in git, and nobody else lets it in | in order (`rollout.rs:349`, `:665`; `core_base.rs:57`). Known: switching to another branch in the checkout while such a change waits gives it up | `core_merged.rs`; 4 rules taken out, and one of them nobody had missed: a receipt is shown only behind a word that the kernel has written |
| The judge of the core | the commits with `M5.3 §10.8`, `§13` and `H10` | the code of a change, written by a model, runs on this computer | in order: it runs behind a wall that is tried before it is used (`core/wall.py:293`), without the words of the person, and nobody of it stays at work (`core/left.py:149`). **One fault, repaired:** a receipt still counted after a change of `python/harness_protocol`, which the judge loads before any wall stands (`ae325e554`) | `python/tests/harness_eval/core`; 11 rules taken out, and one of them nobody had missed: an old test has to pass each time, not only the last |
| The warden | `e2f126746` `df716cefb` | nothing | in order. Whoever is shown no process for five minutes leaves the folder to the next kernel and does not guess | `sandbox::warden` |
| A kernel that cannot write, a home of another version | `99a60a892` `80f20bad4` | nothing | in order. What was missing is there now: a file that is closed for the kernel has a code of its own, `ERR_FILE_CLOSED` (`367799cd1`) | `startup.rs` |
| The text of a document of a stranger | `7079c4aec` `ec97325f1` `fc3fca6e2` `6271921da` `5fd18ef86` `89c486583` | a new library, pypdf, reads what a stranger has written, behind a wall of its own | in order. What builds that wall was not on the list, and is now (`8b0e16824`) | `scripts/tests/test_ring0_sources.py` |
| The hub: a plugin or a skill of a stranger | the commits with `M8.6 §12` | a person can look at a part from a folder and copy it | in order. It reads and copies, and starts nothing. What it warns about is a search for known shapes, as `hub/concerns.ts` says itself, and holds nobody | `packages/organ-sdk/test/hub`; 5 rules taken out |
| Checks, packaging and the setup of the tests | `92d75fbf4` `6817ea089` `2609b9041` `bc00278c0` `7cfef4129` `6feaefe19` `bedc277f4` `8c8380f8c` `20c73321f` `2acc6ca7e` `b6d212362` | nothing. A check that was silent says no now | in order. No test of the core has lost an assertion since main (three were written anew, and ask the same or more) | `scripts/tests` |
| Tests only | `f4c79ed00` `bf4a8d040` `e8fc2a998` | nothing | in order | |

**Protected changes whose title does not say so.** Of the 157 titles 124 do not name Ring 0. Most belong to the judge (`M5.3`), where
nobody looks for anything else. These a reader of the titles would pass over:

| Commit | What it changes on the list | Verdict |
|---|---|---|
| `5c6987bf5` | `Cargo.toml` and `Cargo.lock`: `tree-sitter-go` 0.25.0, a parser in C | in order. Only the program `harness-code` holds it, which runs in the sandbox of a run. The kernel does not |
| `5a3211136` | the same files: `tree-sitter-language` 0.1.9 | in order, it was in the lock file before, below the other parsers |
| `8ce0ef89f` | the method table of the kernel: a search in the code says which endings are read | in order |
| `e3edfef23` `2c77f0ff2` `a5dc069ec` `1c57d9b41` | `pnpm-lock.yaml`: `parse5` 8.1.1 with `entities`, and `jpeg-js` 0.4.4 | in order. None has a script that runs when it is installed. The decoder of pictures has a limit for points and memory |
| `1553ce173` `b26da54c7` | the judge, inside of a commit about something else | in order |
| `b6d212362` | a script that only lists functions | in order |

**What the first reader has written, and nobody else has read:** `25f7504b7` `dee79aa63` `8b0e16824` `ae325e554` `ce746b44c` `6f63a6b65` `367799cd1`
`4387d299f` `c6d8e9084` `7ba597822`. The second reader has read these ten and found them in order, so each has one reader besides
its writer.

**What was not read line by line:** the tests of the core. Their list was compared with main for assertions that are gone, limits that are higher and
tests that are left out, and a part of them was read.

**What the second reader says.** Read up to `4b6b506b7`, and beside it `adc4e3102` (the proxy and the certificates of a company), `391583f75` and
`d30fddc4c`: in order as a whole. The verdicts are the same in every row but one. The judge of the core had two gaps, and both came when the guides
and the release got tests of their own: a new file in `docs/guides/check` could take the place of a library in every test that the judge starts
(`f727271da`), and nobody said that the judge asks no test of the release, of the guides and of the desktop app (`467327daf`). 85 rules were
taken out by hand, most of them chosen before this page was read. Six of them no test had missed, and each has a test now.

**The six commits of the second reader** have a reader of their own, who wrote none of them: `f727271da` `467327daf` `8850cadd5` `3ed568532`
`034be3245` `96aabae53`. In order. The first two change the judge and only make it refuse more, the other four are tests alone.

**The second reading of the sign-in, the key program and the schema.** `e0872b001` (when to ask a provider again), `48b373221`, `37add6eee` and
`850b38117` (one more word of a schema) are in order. `e9a75939e` (a program of the owner prints a key) and `50aa9a901` (the kernel keeps a sign-in at a
server of tools) are in order with three repairs. The program of a key could lie in a project, where a model writes, and the kernel starts it outside of
every sandbox (`cafc91585`). A run could write lines of its own into the log of the kernel (`3975f603c`). And a sign-in of another home with the same
store of the system counted here, although nobody could see it (`ecaa79086`). 40 rules were taken out by hand. Four that no test had missed have a
test now (`28fc17868`).

**These four commits** have a reader of their own, who wrote none of them: `cafc91585` `3975f603c` `ecaa79086` `28fc17868`. In order as they stand
together. The first two do not build alone: a parameter of `open_for_request` stood in the wrong place of the file, and the third one puts it right. So
whoever looks for a mistake commit by commit leaves these two out. One way stays open, on purpose: a word that hides a path in itself, such as
`--file=/a/project/x` or the text of `sh -c`, is not taken apart, because only the program knows what it means.

**The password of a proxy and the key of a collector of traces.** `37e240d75` and `7b32e4b29` have two readers, `e3b3c927a` has one, who wrote none of
them. All three are in order. The library that speaks with the proxy prints the first letter of the user at most and never the password, in no error
either, and `a_proxy_that_wants_a_password_gets_the_stored_one_and_nobody_else_sees_it` holds that. The password goes to the proxy itself without
encryption, because the address of a proxy is `http`. 15 rules were taken out by hand. Two that no test had missed have one now (`15d97d5df`).

**How a call ended, for a hook, and two tests about the key of a collector.** `76f950f36` and `15d97d5df` have a reader of their own, who wrote neither.
Both are in order. The first adds one optional member to what a hook gets, the same in the three languages, and the kernel does nothing with it. It
gives no right: the answer of a hook after a call changes nothing. What fills it (`93344398f`, not on the list) cleans the result of credentials
before a hook hears it. No test held that, and one does now (`863009ead`). The second is two tests and no code. Four rules were taken out by hand (the
mark of the header, the refusal and its reason when the key cannot be read, and the look at the signs of a key), and each time one of the two turned red.

**The scan of a stranger's plugin.** `b11a5f294` (it reads the names too, and the list of tools as a model gets it) and `72a056b86` (it goes to the ground
without calls inside of calls) have a second reader, who wrote neither of them. Both are in order, with one repair. Both only make it refuse more. Tried
with 19 values: names, `__proto__`, a sign as a number, half of a pair, 300,000 values inside of each other, texts of 8 MB. All but two end as they should.
Those two were texts with 200,000 findings: they ended the program, so one plugin hid all others of its place (`8e85d2a60`). Seven rules were taken out by
hand, and a test noticed each. Two things pass, as before these commits: a key in a list below the name `api_key`, when it has no known form of its own, and
the signs U+FE00 to U+FE0F, which choose the form of a letter and could hide a message for a model.

The repair `8e85d2a60` was read by the orchestrator, who has not written it: the same texts are looked at in the same order, and only the way in which
the findings are gathered is another one.

**A stored key for a server of tools.** `0fe907b35` (the kernel adds the key to the messages to a server with an address) and `1e08eef59` (the kernel
starts the program of a server that gets a key) have a second reader, who wrote neither of them. The first is in order. The second had one gap: a list
of folders is one word, so `PATH=/project/bin:/usr/bin` passed, and a model could have written the program that gets the key. `ca60a2227` closes it, also
for a program that prints a key, and with it three more ways into a project: a link in the middle of a path, a folder that nobody has made yet, and a
way that goes up. `19d70656d` adds the comma and the semicolon as signs between places. Both were read by the same second reader and are in order.
What the reader looked for: the question names every key and is bound to the words, the variables and the keys of the program; no rule counts as a yes;
the yes is used once, after the keys are there; what the program says loses stored and printed keys; it ends with the run, the file and the kernel.
So the sentence above about `--file=/a/project/x` is no longer true: a path behind `=`, `:`, `,`, `;` or a space is looked at. A path right behind a quote
in the text of `sh -c` is still not seen.

**The judge asks again about a test that refuses.** `98ca7bbec` (a new test that said no to none of the drawn mistakes is asked about others) and
`f119dd72e` have two readers, each of whom wrote only one of them. The first alone was not in order: a refusal that stands alone in its file could count
its runs and guess which one is a mistake, and it got through in 43 of 100 trials with the real drawing. `f119dd72e` lets the mistake that shows a refusal
come again among four right versions, so that this way gets through in about 1 of 100, looks at the time before each run and not only before each draw,
and takes an error for no "no" there, except in Rust, where nobody can tell the two apart. Both are in order together. 13 breaks by hand, one of them
unnoticed and with a test now. The runs of the stories B1 to B4 were judged before these two commits, G2 after them.

**A red check is no success.** `2da4cf741` (`crates/harness-ledger/src/runs/finish.rs`) has a second reader, who has not written it. In order. It only refuses more: a
check that failed refuses the end `succeeded` also when the contract does not require it, and one that was left out does not. No rule was taken out by
hand. The kernel knows only the results that stand in the receipt, so a red check that a worker does not name is not seen here.

**The end of a run of the judge.** `d2ce959fb` (the judge ends what its runs leave behind) got no yes from its second reader: it sent the signal first and
looked afterwards whether the two files that mark a run were still there, so in a very small window it could have ended a program of another tool.
`b9772113f`, written by that reader, looks before each signal. The orchestrator has read it, who wrote neither of them, and both are in order together.

**The Arena reads the runs of this harness again.** Since `1c15da13c` `run --json` names the limits that came near, and the reader of the Arena refuses
every name that it does not know. So until `ae5bf41f4` no attempt of this harness could be read, and a trial of a change would have measured nothing.
That commit adds this one name. It was read by the orchestrator, who has not written it, and is in order: every other unknown name is still refused. Two
breaks by hand: without the name, `packages/cli/test/arena-reader.test.ts` (the real reader reads a real run, so the next new name cannot slip by) and
the recordings turn red. With a reader that drops what it does not know, no test turned red; `3078cbc19` adds the one that does.

**Which tests did not run, and why.** `54cb539cc` lets the end of a test run name each skipped test with its reason. It was not in order: the setting took
the names of the failed tests away from the same list. The exit code and the results that `scripts/check.sh` counts were right all the time. It was read
by the orchestrator, who overlooked that one letter takes the others away; found by its writer, repaired in `c136e34d7`, which names both and has a test.
Two breaks by hand, both noticed. `2d33567cd` lets the check on a computer of GitHub build and start a kernel of a release, and no script of ours; two
breaks by hand, both noticed. `c136e34d7`, `2d33567cd` and `3078cbc19` were read by the orchestrator, who has written none of them, and are in order.

**A yes to a change of files.** `28e19b31b` (the kernel makes the lines of a change itself, from the bytes before and after), `6d515a16d` (it keeps the
question with each path and the digest of its bytes, and `trust.approval_use` takes a yes once and for exactly these bytes) and `b2114c6e2` (the pages of
the kernel name the new method) were read by the orchestrator, who has written none of them, and are in order. What was looked for: a file that changes
between the question and the yes needs a new yes; lines that had no room are counted, so nobody takes the shown ones for all; a stored secret is covered at
its place, and what nobody would see is written as its number; a phone hears of the change, and its yes is given where the lines are shown.
A second reader of `28e19b31b`, who has not written it, found one gap: a last line that lost its end in a file with the line ends of Windows stood there twice with the same
words, and a new file with such ends did not say so. `e5334be83` closes it. What is left: a file of 8 MB with only empty lines takes the
kernel some hundred megabytes for a moment (counted, not measured).

**What a search in earlier conversations may give to a model elsewhere.** `75db6c3cc`, `a2bfba1cb` and `b8b56c71d` (`crates/harness-ledger/src/entry_search.rs`) were read by the writer of the
rows of gate M8, who has not written them. In order: they only keep more on this computer.

**The judge asks a second time with more patience.** `c00aada6d` (`python/harness_eval/core/lost.py`, `tests.py`, `wall.py`) has a second reader, who has not written it. In
order. An old test that did not pass on the new code is asked once more, and its program may then be silent for ten times the limit of a test and not for three times. What
hangs is still lost: shown by a test in Python and in TypeScript, and by a trial in Rust. Judged code can learn that it is asked again, because the time stands in the command
line of vitest, and it wins nothing: the same test has to pass on the same code. When the time of the whole check ends there is a no, or in Rust an end without a receipt, and
never a yes. The reason in the answer is one of our own sentences. What is left: a test that became minutes slower is no longer called lost, and the answer does not say so.
Five breaks by hand, all noticed.

**Git in the sandbox reads no settings of the computer.** `4b7f58822` (`sandbox/plan.rs`) has a second reader, who has not written it. In order by reading, no break by hand.
Two variables tell git to leave the settings of the system alone, which lie in a closed folder. It opens nothing: git reads less than before.

**The observer counts short forms that were not enough.** `306837745` (`crates/harness-ledger/src/observe/steps.rs`, `observe.rs`, `table.rs`) has a second reader, who has not
written it. In order by reading. A name counts only when it looks like one of ours, else it is `other`; the number has a limit, and there are at most as many names as in the
other lists. No word of a person and no output is in it.

**Twelve accepted cases in the template of a tool pack.** `4e14f4941` (`packages/organ-sdk/test/templates.test.ts`, `templates/organs/toolpack_template/cases.json`) has a second
reader, who has not written it. In order: ten more cases, each answer counted again by hand. A trial asks for twelve (`EXAMPLES` in `prove/ability.py`).

`015922caf` changes one comment of `wall.py` and adds the test in TypeScript. It was read by the orchestrator, who has not written it, and is in order.

**A kernel that is asked by many at once, and a lesson of the person on a busy computer.** `51a662506` (the first connection of both clients tries five
times more, for less than half a second, when the system refuses it because its queue is full; a call after a lost connection does not) and `9a43bd28f` (a
trial of what the ledger knows as taught by a person waits neither for a quiet computer nor for the next day; the name of a lesson alone opens nothing, three
trials for one case and the limit of a day stay) were read by the orchestrator, who has written neither, and are in order.
A second reader, who has written neither, found the first one in order on a Mac and not on Linux: there a full queue has a word of its own (`EAGAIN`),
which neither client knew, and the new Python test would have waited for ever on GitHub's computer. `992de6c88` repairs both;
Linux itself was not tried. The second one is in order: only an event that no worker can write makes a lesson one, the kill switch is asked as before, and the
yes counts also in away mode, because it is the owner's own.

**An act that was certainly never begun.** `f21bc59c6` (`run.settle_effect` takes `not_applied` and closes the effect in one transaction, as an unknown one that somebody
has looked at) and `08b6611cf` (two sentences of the benchmark page) were read by the orchestrator, who has written neither, and are in order. The worker gains no power: it could
always say `confirmed`. After somebody has said that nobody knows, `not_applied` is refused, and while the kernel runs the command of an effect the worker can say nothing about it.
A second reader, who has not written `f21bc59c6` either, finds the same: a run that waits for another effect goes on waiting, and of several files the runtime says it only before
the first one is written.

**Everybody who waits comes in.** `8b3b3745c` (one turn of the loop takes in all clients who wait, at most 64
([`server.rs`](../../crates/harness-kernel/src/server.rs)), and nobody after the word to stop) and `992de6c88` (the word of Linux
for a full queue counts as a refusal too; not tried on Linux) were read by the orchestrator, who has written neither, and are in order. Nothing is read from a client in that turn,
so a silent one holds nobody up. `e5334be83` (the lines of a change say that a file gets or loses the line ends of Windows) was read by the orchestrator too, and is in order.

**Four small ones that no part above names.** `e218f388f` (the table of methods as a program writes it), `fc3ab4b0c` (a new test about what was taken from other projects), `82b648daf`
(two lines of a test in another form) and `141432bd4` (a client that starts a kernel says at once why the kernel refuses; only after a start that has ended for another kernel does
that one keep its ten seconds) were read by the orchestrator, who has written none of them, and are in order.

**A rule of the owner about one value of a tool.** `fc8af5a57` (`rules/set/tools.rs`, `permission/engine.rs#judge_call`, `server_file.rs#names`) has a second reader, who has
not written it. As it was: NO. The kernel knew the server of a call by its name and its command, or its host and port, and a project can have a server with the same ones
and another environment, other headers or another place at the same host. The run uses that one when it cannot read the file of the owner, or when the owner wrote theirs after
the run had begun, and then the rule about the owner's server opened calls to it. `9c4a532ab` closes it (D301) and, with the test in `e2e06eae6`, needs a reader of its own. With it: YES. A
refusal, a question of the owner, a ring, and the modes `ask`, `plan` and `sandbox_eval` stay above an allowance; a value that stands twice, deeper, in another type or
spelling opens nothing. What is left: a server that the owner starts by a name inside of the project (`node server.js`) is a program that a model can have written; its
start is asked about each time, as before, and the rule about its calls does not ask again.

**A rule about one value of a call.** `fc8af5a57`, `9c4a532ab` and `e2e06eae6` were read by the orchestrator, who has written none of them. The first one is in order only together
with the second one, as the second reader says above: they are landed together. A right gets wider on purpose. What an allowance needs was looked for in the code: the exact text at
the top of the values, no other member of that name in any depth, the word of the run and the file of the owner, no question of a ring or of the owner about the server, and never
the mode `ask`.

**The whole list, made by a program (2026-12-29).** Each commit of `main..build/orch-next` and of `main..build/o-mcp-keys` was held against the rules
of `policy/ring0.toml` as they are now: 1,624 commits, 276 of them change a protected file, and 40 of these 276 are joins. 160 of the other 236 lie in
the range that both readers of 12-28 have read, as they say above. A third reader, who has written no line of any of the rest, has read the remaining
76 whole, and what 16 of the joins say in a protected file that stands in neither of their two sides. So every commit of the list has two readers who
have not written it, but for three: `551837347` (a reason in words), `fd3014fca` (tests alone) and `a5cfdd870` (several keys of a provider) had none
before. The orchestrator, who has written none of them, has read them after this reader: YES to all three. `360988f5b` and `99d5f7e65` were written in
this reading. The reader of the keys (k-keys) and the orchestrator have read both: YES. The reader of the keys has measured the pairs of texts again:
620 that differ looked the same before `360988f5b`, and what is left afterwards are other orders of the same lines. `eaf03938d` (tests alone) has the
YES of the orchestrator and of the reader of the keys: each of its four tests goes on to a start or a request that succeeds, so none is green only
because everything is refused. `e7effa2a9` (tests alone) has the YES of the reader of the keys, who held its three tests against the lines that they
ask about, and of the orchestrator, by reading. None of these got a no.

**What this reader tried.** The commits that had one reader, against a real debug kernel in a home of its own where a kernel was needed:

- `9c4a532ab` and `e2e06eae6` (whose server it is): in order. The word `is_own` is said by the one object that was read out of the file of the owner,
  the kernel looks into that file too, and no request can write the answer of the kernel (`is_of_owner`). A lie of the run about its own server wins
  nothing that the file does not say. That a line for a shell names no server had no test (`99d5f7e65`).
- `e5334be83` (the line ends of a change): in order with `360988f5b`. All pairs of texts with up to five signs out of a small alphabet were put
  through it, 1,861,860 of them. A last line that ends with CR alone after the change looked the same as one with a whole line end. Now no pair that
  differs is shown without a difference; in 534 pairs a gone and a new line have equal words, each time because lines have changed their order.
- `8b3b3745c` (everybody who waits comes in): in order. Eight threads opened about 90,000 connections in twelve seconds. 65 honest clients were served
  meanwhile, the slowest after 0.6 seconds, 14 heard that the kernel is not there, because the queue of the system was full six times in a row, and
  the word to stop ended the kernel in the middle of it after 0.1 seconds.
- `992de6c88` (the word of Linux for a full queue): in order by reading. Linux itself is still not tried.
- `f21bc59c6` (an act that was certainly never begun): in order, a third reader of it.
- `a5cfdd870` (the run names a key out of the list of the owner): in order. Eleven values that are no listed name were sent to the kernel, among them
  a list, a number, another spelling, a name with a sign behind it and the names of the kernel's own secrets: all refused, and nothing left the
  computer. Neither can a run name a key where the settings have no list, and a worker cannot ask for the names (`guards.owner_budget`). An answer
  that repeats two of the keys comes back without both. What is left: a listed key that nobody has stored takes the reservation with it, so the next
  key needs another one, and the month counts one request of it although nothing was sent.

41 rules of the protected commits were taken out by hand, one after the other: 20 of the ones above, and 21 of the programs and servers with keys, the
sign-ins and the judge. No test noticed five of them, and each of these has a test now (`99d5f7e65`, `eaf03938d`). One more was not noticed and stays
without: when an old test takes a new case out of a table of the code and that case fails, nothing would notice if the judge counted it among the
tests that say something (`NothingLost.judged`). It is not counted.

**What was read and not tried again.** The keys and the sign-ins of servers of tools (`50aa9a901`, `0fe907b35`, `1e08eef59`, `ca60a2227`, `19d70656d`,
`ecaa79086`, `3975f603c`), a program that prints a key (`e9a75939e`, `cafc91585`), the scan of a plugin (`b11a5f294`, `72a056b86`, `8e85d2a60`), the
judge (`f727271da`, `467327daf`, `ae325e554`, `98ca7bbec`, `f119dd72e`, `c00aada6d`, `b9772113f`) and all the others: in order. Seen, and no reason
for a no: a path behind an `@` in the words of a program is not looked at (`java @/project/args`), as one behind a quotation mark is not; the
certificates that `config/network.json` names can lie in a project, where a model writes; `config/names.json` is written without a look at its length.

**The joins.** In 16 of the 40 somebody had to write a word in a protected file. Each was held against its two sides. What stands there comes from one
of the two or from both, and no rule was lost: where both sides had closed the same gap of a pattern in a command, both answers stay (`6cda32c78`).

**The exceptions for the archive of a release.** `e6947e28f` (Ring 0, 17 exceptions in `policy/private-scan.toml`) was read by somebody who has
written none of it: YES. The reader of the keys (k-keys) has written none of it either and is the second one: YES. The owner said yes on 2026-12-29. Tried on the
archive of a real release of that day, unpacked, with 9,065 files: without the exceptions the scan names 524 places, with them none, and
each exception is the only one for at least one of these places. Then something private of eight kinds was
written into one file under each of them. Only the kinds that an exception names for this file stay silent there, and in a program addresses and
telephone numbers, for which the scan never looks there. The name of the person who builds is found in every one. No file of the repository has such a
path, so nothing changes for a commit. A pattern is wider than its reason in three places, and none of them hides more than an address or the name of
a header:

- Addresses in `node_modules/*js`: the pattern covers 4,940 files and ten need it. There the address stands in a comment, and once in the text of an
  error.
- Addresses in everything below `site-packages`: the reason names metadata, licences and the list of parts. Fourteen files of source need it too.
- `assigned-secret` for the signer of AWS: the reason names examples in type files, and no type file ships. What is left are two files with the name
  of a header.

The kernel needs its exception because three words of its rules stand one behind the other in the program (`/Users`, `/home`, `/root`). The test that
asks whether each exception is needed cannot say that: its kernel is one for tests, which names the folders of the computer that has built it. The
exception is not the only guard there. `packaging/parts.py` refuses to pack a program that names a folder of its builder (`check_names_nobody`). Not
run in this reading: the tests of the commit, which build a whole archive. What is left, seen by the second reader: that guard knows the folders of the
computer that packs. A kernel that was built on another computer and packed here would pass it, and the exception would keep the scan silent about
the folder of that person. So a release has to be built and packed on one computer.

**A reader that is too slow.** `e4433829a` changes two protected files, `packages/protocol/src/client/follow.ts` and `live.ts`, and its title does not
say so. The orchestrator says YES, and so does this reader. Whoever follows a run and does not draw it from its snapshot gets the events that the
kernel has left out from the ledger, with the call and the token that they have already: no right is new. Looked at: the end of a run inside of these
events, live events that come twice, an answer beyond the size of a line (an event holds a summary, so a page stays far below it), and a gap, which
the kernel never gives as a page. Its tests were run, the one with a real kernel too, and six rules were taken out by hand. One of them says what the
kernel says already. Two others no test noticed, and they have one now (`e7effa2a9`). What is left: when the ledger has lost events, nobody is told
that some are missing.

**The links on the way to Python.** `18ec85734` (Ring 0, `python/harness_documents/wall.py`), written by the orchestrator: YES of this reader and of
the reader of the keys (k-keys), who followed the ways by reading: the wall opens of a link only what the system tells about it, the links are those
of the very path that is started, and a circle ends. The reader of documents may now see that each link on the way to its own Python is there, and
where it leads. Tried behind the real wall of this Mac, with a link that lies in a folder of somebody else and leads to a file of the person, to a
link in their folder, to that folder and to the top of the disk. No file and no list of names became readable that was closed before. What such a link
gives away is that the folders above it are there, and the size and the time of the link. Whoever can turn a link on this way chooses the program that
opens the documents, and that was so before. Seven rules were taken out by hand. The one that no test noticed is the way of an installed harness, a
whole path to a link of Homebrew, and it has a test now (`e7effa2a9`). What is left: on Linux the wall shows no links, so a Python that is reached
through one outside of the folders of the system opens no document there. Nothing is open by that, and it was not tried.

**Several gates at the end of one landing.** `6ba49a44b` and `6d40c6138` change `scripts/land.sh` and its tests (D314), and the orchestrator has
written both. YES of this reader to both, and YES of the reader of the keys (k-keys) to both, who attacked the second one in a clone. A landing may
name several gates after its chunks, in their order. The full check and the tests without a network run once, on the result of all. Then each gate is
asked for itself, after the records of everything before it are committed, and one that is open keeps the whole batch away from `main`. With the second
commit no gate lands without the one before it, which has to be `done` on `main` or to stand in the same batch. Read with it: `record.py`, `gate.py`,
and which checks of the phases a gate has to prove once the others have passed. Tried in an unpacked copy: the tests of the gates and of the batches,
and ten rules taken out by hand. No test noticed two of them, both about the state on `main`: that a gate which is `done` there counts, and that no
other state does. The same line was asked about the real `main` instead, where gate-M4 has passed and gate-M5 has not, and it said so. A test for both
came with `038bac109` (test only), written by this reader: YES of the orchestrator and of k-keys, who saw it red with three breaks.

**The test of an older ledger.** `3f00f1b73` (tests alone, `crates/harness-ledger/tests/ability_exams.rs`), written by the orchestrator: YES of this
reader and of the reader of the keys (k-keys): `0026_key_names.sql` adds one column and nothing else. One line takes the column of
`0026_key_names.sql` away again before the older ledger is opened. Every step of the list was held against the migrations 14 to 26, and the three
other tests that go back before the newest one know the column already. No assertion is touched. Read, and not run by this reader.

**The test of the numbers on the benchmark page.** `66a07bdce` (tests alone, `python/tests/harness_eval/report/test_numbers.py`), written by the
orchestrator: YES of this reader and of the reader of the keys (k-keys). One line is gone that crossed off two names of milestones, and the page has
had none since `08b6611cf`. The test is no weaker by it. At its end no digit may be left that nobody took, so the old words would be red now if they
came back. Run on this head: green.

**The night of the last landing.** Three protected commits, each with two readers who have written none of it, and no no:

- `5f73d0417` (tests alone, `scripts/tests/test_ring0_sources.py`), written by the orchestrator: YES of this reader and of the reader of the gates.
  The test asks which sources the judges and the maker of unseen tasks open. Another test had left compiled copies beside them, Python opened those,
  and a landing of two hours ended red. The programs of the test look for compiled copies in an empty folder now. Both things that it asks stay as they
  were. It was red with such copies there before, and is green with them and without them.
- `4e0c0ffec` (tests alone, below `crates/harness-kernel/tests`), written by this reader: YES of the reader of the story G2 and of the orchestrator. The
  next kernel of a test began before the killed one was gone, and the old socket still took a connection. This was seen in the real kernel with 100
  connections between the two. The test waits for the end now, so a kernel that only drops its connections and lives on is red, which it was not before.
- `8642c373c` (`crates/harness-tokenizer/src/growth/mod.rs`): YES of this reader and of the reader of the story G2. It changes which reason is named
  when the count of a model is not corrected, and never whether it is corrected. What is left: a provider with a few stray high numbers can be called
  another tokenizer a little more often than before.

**The patience of the kernel's test client.** `ee59be4b3` and `24168378d` (tests alone, `crates/harness-kernel/tests/common/client.rs`). The first one
let every test wait two minutes for a line and not twenty seconds. NO of two readers to it as it stood, the writer of `4e0c0ffec` and the reader of
the keys (k-keys), who has written neither of the two: the limit is a part of what the tests say, because a line that does not come in time counts
there like a connection that is closed. The second one takes it back: YES of the reader of the keys. The file is the same as before the first one,
sign by sign, so the two together change nothing. A test that has to wait longer says so itself (`wait_up_to`). What is left, and was so before: a
kernel that is silent for twenty seconds looks to such a test like one that has closed the connection.

**Before the last landing of the gates.** Seven protected commits, the first four written by the orchestrator:

- `c24eb1776` (tests alone: `crates/harness-kernel/tests` and `python/tests/harness_protocol/client_support.py`): NO of both readers as it stood, and
  YES with `0465a7736`. macOS looks through each new program before its first start, one after the other, so every test that made a copy of the kernel
  stood in one queue. The kernel gets a second name there now. One test lets a command that was allowed write over the kernel of its checkout: with a
  second name that would have been the kernel of all tests, and the wall would have said no for the second name alone, so the rule of Ring 0 would not
  have been seen. No other test writes over that program, changes its rights or gives its folder to a run.
- `0465a7736` (tests alone, the same folder): YES of both readers. That one test has a real copy again. Where something stands already, no second
  name and no copy goes, and the test ends with the name of the place.
- `abeaf859d` (`scripts/harness_dev/steps.py`): YES of both readers, with two finds that `d0901fb62` has repaired. Up to twelve test files of
  Python run at once while the computer has processors left, and six always (D373). The class was taken out of the file and played with sixty short
  waits: each name once, six at a load of 1,000, and the place is given back when a file throws. How a file is run and judged has not changed. On a busy
  computer the seventh to the twelfth slowest file began last, because whoever had just ended went before those that waited.
- `d0901fb62` (the same file): YES of both readers. A name is taken only when there is a place for it, and the number of places grows and falls
  by the load every fifteen seconds. Played in the same way: each name once and exactly in its order, six on a very busy computer, twelve on a quiet
  one, and six again when others need it. Its test was red both times with the old order put back. With the old pause put back it was red both
  times too, but green when it looked a twentieth of a second later, so that fault can pass it. What is left, and only on the side of a no: on a
  system that cannot tell its load the step fails.
- `3f774b879` (tests alone, `scripts/tests/test_check.py`), written by the orchestrator: YES of this reader, and NO of the reader of the story G2 as
  it stood: with the longer pause nobody asked for a place after the first file that ended, and the test would have been red. It was, in a run beside
  it. YES of that reader with `4993d138f`, which waits a whole pause first. The played load says what it stands in for, as the check of the stand-ins
  asks. The times are longer, and the count of the files that have begun is waited for. Played with each of the two old faults put back: red both
  times, and the one with the pause no longer by luck, because a place that has to be won anew needs three seconds and the test waits two and a half.
- `15a0d2469` (`crates/harness-trust/src/rules/command/words.rs`), written by the orchestrator: YES of both readers. The other one looked at each
  place that asks whether a word is fixed: none turns a question into something allowed. Behind quotes with nothing in them zsh begins a word anew, so
  `""~/x` is a place in the home folder there and plain letters for `/bin/sh`. The word is not fixed now, and nobody says what it means. zsh and sh
  were asked about 2,401 words with an empty quote and two more pieces of the random test: with the rule none is called fixed that one of them
  changes. The names of commands and the files of a redirection are read by the same lines. What is left, and was so before: in an assignment zsh puts
  the path of a program also behind a second `=` or a `:` (`a==ls`, `a=b:=ls`), and the reader calls that fixed. Our own commands go through
  `/bin/sh`, which does not do it. `8e23b6635` repairs it.
- `7779e4e02` (`scripts/no-network.sh` and its test), written by the orchestrator: YES of both readers. The other one asked the running programs of a
  real login behind the wall: `sshd` and `sshd-session` have no network, and `sshd-auth` has closed itself in. `/usr/libexec/sshd-auth` is outside of
  the wall of the tests without a network (D374), because it closes itself in and macOS starts no sandbox inside of another one. Tried without a
  server, in a small program that puts on the profile which the helper names: behind the wall the system refuses to start it, and outside of it that
  profile refuses every connection, both ways to look up a name and every other program. The helper has no call that starts a program, and it ends at
  once when somebody starts it by hand. So it is a smaller hole than `sandbox-exec`, which has been outside from the first day. The new test runs the
  probe over a real login, so it sees an exception for `sshd`, for the program of the session, and for the shell and the Python of the login. A
  program that is not on this way, such as the client `ssh`, it does not see; since `3a6c7704f` (the head of the script and one more test, asked for
  by both) a test holds the list of the programs outside. The login with other exceptions was read here, and not run.
- `366d4506f` with `58ceaf196` (`scripts/no-network.sh`, `docs/guides/check/doc_check/wall.py` and their tests), written by the orchestrator: NO of
  both readers to the first one alone, and YES of both to the two together. The Chromium of the tests is outside of the wall too, and `/usr/bin/top`
  beside `ps` (D374). The wall of the guides takes its rules from the same script, and with the first commit alone it did not start any more: both
  found that by themselves, and the second one repairs it. Tried with a small program under each name: only `chrome-headless-shell` below the folder
  of the browsers is outside. `top` calls nothing that starts a program or opens a connection. In the steps of this run each start of the Chromium has
  the door of the program, which is behind the wall. What is left: a test could put another program at that place, and the browser tests of
  `apps/web/e2e` start the same file without a door. Only a sentence keeps them out of such a run.

**The small round after the gates (2026-12-30).** Each commit has a yes of two readers who have not written it, but for the ones that say so:

- `cd4dcf8bb` (`crates/harness-trust/src/rules/command/unwrap.rs`, `known.rs`), written and found by the reader of the story G2: YES of this reader and of
  the orchestrator. **A real hole, and older than this round.** The reader of commands passed over the options of a shell that a command starts, and
  took everything behind a `#` for a comment. A shell started with `+O interactive_comments -ic`, or a zsh with `-is`, runs it. So a command that always
  needs a question could stand hidden there, and nobody was asked. Tried with harmless words before the repair: the sandbox refused the network and
  every place outside of the project, and in the modes that may write a file of the project was written over. Deleting there was not tried, and it is
  the same right. Now only a short list of options leaves no doubt, for every shell that the reader knows, and all others ask. A random test compares
  the reader with the real sh, bash, zsh, dash and ksh. It found one more by itself, `sh -kc`, which is closed too. Nearly 28,000 commands were judged
  before and after: none became allowed, and some rare forms ask now that did not. This reader tried 21 forms of its own.
- `8e23b6635` (`rules/command/reader.rs`, `words.rs`), written by the reader of the last gates: YES of this reader and of the reader of the story G2. A
  word like `a==ls` or `a=b:=ls` is not fixed where zsh takes it for an assignment. A large number of made-up commands was judged before and after: every
  answer that changed went from "allowed" to "asked". What is left: a rule file of an owner whose own example has such an assignment is refused when
  it is loaded.
- `7e49a0a23` with `bce79f9ef` (`crates/harness-store/src`: `names.rs`, `artifacts/tree.rs`): YES of both readers to the two together, and NO of
  this reader to the first one alone. The store takes two names for one exactly when the disk of a Mac does. On a disk that keeps such a pair apart
  an old active version with both had no way out; the second commit, written by this reader, opens it, and a new version with such a pair is still
  refused. `48a1f0534` (tests alone) holds that on a small disk of its own that knows capitals: YES of this reader and of the orchestrator.
- `c289a7a33` (`crates/harness-tokenizer/src/growth/worth.rs`): YES of both readers. It counts and decides nothing.
- `7284da60b` (`crates/harness-kernel/src/rules.rs`, `crates/harness-ledger/src/routes.rs`): YES of this reader and of the reader of the story G2. A new
  route whose estimate has its low end above its high one is refused, and an old one is still read. `6fd56a113` and `331f2463d`, written by this
  reader, repair one word of the list and the place of a sentence: YES of the reader of the last gates and of the orchestrator.
- `03bcc0192` (`crates/harness-kernel/src/rules.rs` and two tests), written by the orchestrator: YES of two new readers, both by reading alone. The
  list names no file any more, because three tests took each name for a file that the program opens. The names stand in the test that looks for them.
  What is left: the list of exceptions counts for a whole file, so a later look of `tests/rules.rs` at another place is not noticed there.
- `9d4e3c431` (`conftest.py`): YES of both readers. `python -m pytest` without a file collects every test, and one file is read as before.
- `897e4b8de` (`crates/harness-kernel/src/kit.rs`, `packages/organ-sdk/src/judge.ts`), written by the reader of the story G2: YES of the reader of the last
  gates and of this one. A kit that breaks off says why. An error whose detail was no text had been passed over, and a passed report beside it became
  a passed receipt; any error ends without one now. What is left, both older: a report with a single check that passed is a passed receipt, because the
  kernel knows no list of checks, and signs that nobody can see reach the person in the words of an error.
- `8e5f10e98` (tests alone): YES of this reader and of the orchestrator. The test of a caller who goes away waits until the program really runs.
- `584b0f07d` (tests alone, `packages/protocol/test/client`), written by this reader: YES of the reader of the last gates and of the reader of the story
  G2, who could not make the old one red with a pause of its own. The socket of the test lost the words of a refusal and gave the client no end. It takes
  back `d5e9bfc8d` of the orchestrator, which had given the client more time: NO of this reader, because time was not what was missing.
- `bfe0f7a33` with `00ff7559b`, and `348ac83fb` (`scripts/harness_dev/check.py` and its test), written by the orchestrator: YES of the reader of
  the last gates and of this one to all three, and NO of the first of them to `bfe0f7a33` alone. A full check behind the wall without a network
  refuses the browser tests, and no other run does.
- `972ce1c4d`, `f36456e09`, `0fc22df53` and `d9dbf92a4` (tests alone, below `crates/harness-kernel/tests`), the first three written by this reader and
  the last one by the orchestrator. The first one let every test wait two minutes for a line once more, with longer jobs and a look whether they
  still work: YES of the reader of the story G2, and NO of the reader of the last gates, because four tests noticed less. The next two repair those
  four, and this reader then found eleven others that noticed less. The last one takes the limit back to twenty seconds and keeps what had become
  stricter: YES of this reader and of the reader of the story G2, both by reading alone. Each test is at least as strict as before the round. One
  difference is left: the test of a subscriber who is too far behind passes over the word that the kernel is still there.
