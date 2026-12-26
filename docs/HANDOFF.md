# Handoff

Read this first after an interruption, then `git log --oneline -15` and `git status`.

## State

<!-- table:start -->
| Chunk | Title | Plan | Status | Merge |
|---|---|---|---|---|
| M0.1 | Repository | §3.2, §16, §17, §19 | done | 250aa044a446 |
| M0.2 | Contracts | H1, H2 | done | 0345e046bec2 |
| M0.3 | Test kit | §1.3, §11, H4 | done | 804424d4cc74 |
| M0.4 | Arena runner | §11.1 to §11.4, H11 | done | d9c6827b5783 |
| M0.5 | Tasks and graders | §11.2, §11.5 | done | 8e3450a5f218 |
| M0.6 | Baseline | §11.4 | done | 7ba40ba63fa4 |
| M1.1 | State and recovery | A, B, H1 | done | 2b00c5f363ec |
| M1.2 | Trust | §6, B | done | ed21b9f1c16d |
| M1.3 | Runtime | §7.1, H4 | done | e0baa21a7242 |
| M1.4 | Context | §7.3, H6 | done | 907871124e33 |
| M1.5 | Tools | §7.2, §7.4, H4 | done | 9d7a7c43fef9 |
| M1.6 | Edits and code intelligence | §7.5, H4 | done | 3b4ca767f3f1 |
| M1.7 | Hooks | H5 | done | a2aadd2a6fbe |
| M1.8 | Interaction | §7.6 | building | - |
| M1.9 | Entry points | §7.7, H12 | done | fbe172761300 |
| M2.1 | Model profiles | §8.1 | done | cc6f31fbd6eb |
| M2.2 | Router | §8.2, §8.5, H8 | done | 5e341d3c63ed |
| M2.3 | Orchestration modes | §8.3, H4 | done | fa9ffb085b4b |
| M2.4 | Automatic approval review | §6.2, §7.6 | done | ff466199ea92 |
| M2.5 | Background compaction | §7.3, §7.6, §8.4 | done | 43ae1482e2d9 |
| M2.6 | External workers | §8.6 | done | 7b636eeb8a70 |
| M2.7 | Run view | C, H1, H13 | done | 3ce595b96c93 |
| M2.8 | Experiments E1 to E5 | §11.6, H11 | done | 3d72a074901c |
| M3.1 | Memory vault | §9.1, H7 | done | 9508110223ad |
| M3.2 | Session search | §9.1 | done | f4dc972fed76 |
| M3.3 | Corrections and `/learn` | §9.2 | done | 5999d961dc9d |
| M3.4 | Skills and Curator | §9.3, H9 | done | 36207baeddae |
| M3.5 | Show me once | §9.2 | done | 05c6e379811c |
| M3.6 | Distillation | §9.4 | done | e8b777f1d899 |
| M4.1 | Observer | §10.1, H10 | done | 65cbef036894 |
| M4.2 | Change contracts | §10.1, H10 | done | cfff3f069b6d |
| M4.3 | Promotion gate | §10.3, §11.4, H11 | done | 9159d5e6e404 |
| M4.4 | Shadow mode, canary, automatic promotion, automatic rollback, drift check | §10.1, §10.4, A, B | done | ec2641c805e2 |
| M4.5 | Flag lab | §10.2 | done | 35aced4d39b3 |
| M4.6 | Radar | §10.2 | done | 38c57faa0dad |
| M4.7 | Economics | §10.5, H10 | done | ffa9eb5eff01 |
| M4.8 | Pilot | §11.5, §11.6 | done | 49b87985768a |
| M5.1 | Plugin SDK | §12, H3 | done | 0648f9cf369d |
| M5.2 | Gap detector | §10.7, H3 | not started | - |
| M5.3 | Core code pipeline | §10.8, H10 | not started | - |
| M5.4 | Homeostasis | §10.7 | done | 37278436f255 |
| M5.5 | Overlay and upstream flow | §10.8, §16.2 | not started | - |
| M5.6 | Tokenizer growth | §11.5, H6 | not started | - |
| M6.1 | Cron | §13, H9 | done | d4bd1e310ca4 |
| M6.2 | Channel interface | §13, C, H9 | done | 791927698d74 |
| M6.3 | Voice | §13, H9 | done | dbdac319c799 |
| M6.4 | WhatsApp plugin | §13 | not started | - |
| M6.5 | Away mode | §13 | not started | - |
| M7.1 | Full local API and replayable stream | C | done | 02f73ed643f5 |
| M7.2 | Studio shell | §14, D, H13 | done | 2cc71774d707 |
| M7.3 | History, time travel and traces | §14, §15, H13 | not started | - |
| M7.4 | Learn page and evolution lab | §14, H13 | not started | - |
| M7.5 | Memory, skills, cron, models, channels and settings pages | §14 | not started | - |
| M7.6 | Mobile `/m` | H13 | not started | - |
| M7.7 | Desktop app | §14, H13 | not started | - |
| M8.1 | Installers | §16.6 | not started | - |
| M8.2 | Extra organs | H9 | not started | - |
| M8.3 | Documentation | §16 | not started | - |
| M8.4 | Final Arena report | §11 | not started | - |
| M8.5 | Windows | B | not started | - |
| M8.6 | Plugin hub | §12, §16.5 | not started | - |
<!-- table:end -->

## How to continue

- One chunk: `scripts/worktree.sh M1.4` prepares the folder and the trace file, `scripts/land.sh M1.4`
  merges it after both reviews, with the full check. Several finished ones land as a batch, with one
  check (`docs/guides/BUILD-AGENTS.md`).
- One gate: write `docs/trace/gate-M1.md`, then `scripts/gate.py M1`.
- The whole plan: `scripts/trace.py --all`.
- A checkout needs `scripts/setup.sh` once and `cargo build --locked --workspace` before anything but the offline demo starts in it.

## The repository on GitHub

Since 2026-12-25 the project has a private repository (D64). The remote is called `origin`.

- The local `main` is where chunks land, as before. GitHub gets it as the branch `version-0`: `git push origin main:version-0`. Push after a
  landing, when `scripts/trace.py` has no problem but the one named below, and never with `--force`.
- `main` on GitHub belongs to the owner. One pull request leads from `version-0` to it, and only the owner merges it. After a merge:
  `git fetch origin && git merge --ff-only origin/main`, then go on. When something has landed here since the pull request, that is refused;
  then join it with an ordinary merge, `git merge origin/main`, and never with a rebase.
- Tags of build gates go up one by one: `git push origin m1-build`. Never all tags or all branches at once.
- Before each push the whole history that goes up is looked through for private data, not only the last state: `scripts/scan_private.py` reads files,
  and a commit that took something away still holds it.
- The unfinished branches are only on this computer.
- Every commit has the owner as author and committer (D66): git takes the name and the GitHub address from the owner's own settings, and this
  repository sets no other name. No line about a tool ends a message. All old commits were rewritten that way once, on 2026-12-25; that one push was
  forced, on the owner's word. An old hash finds its new one in `.cache/commit-map.tsv`, and whoever merges an old hash brings the old history back.
- Before the repository is opened to others: put the real account into
  `.github/CODEOWNERS`, switch on Actions and private vulnerability reports, and read `docs/HANDOFF.md` and `docs/trace/` as a stranger would.

## Team

Decision of the owner on 2026-12-24, about 17:50. It replaces the team table and the agent limit in plan §19.2:

- Beside the orchestrator three agents on Opus 5.6 and two on Haiku work at once, all with extra high effort. Reviewers count too.
- What a Haiku agent has built is always checked twice: by an agent on Opus that did not write it, and then by the orchestrator, who reads
  the change against the plan and runs the real thing. For high-risk chunks and Ring 0 it is two on Opus. A Haiku agent never reviews.
- The owner wants it faster: all places stay busy with chunks that do not depend on each other, what is ready
  lands before more is opened, and there are no review or mutation rounds beyond what the plan asks for.
- Everything else in §19 stays: nobody reviews their own work, and agents start no other agents.

## Work in progress

State of 2026-12-25, 19:30. The owner has stopped the work here on purpose, because the usage limit was nearly reached. Nothing runs: no
test, no landing, no agent. Every worktree with open work is clean, and what is not finished stands in a commit that begins with `wip:`
(six old worktrees of reviews that have ended still hold a few probe files). The goal and all rules are unchanged, and nothing of the plan
was dropped on purpose; what had been forgotten stands below.

35 of 61 chunks are on main (M4.3 and M4.4 are the last ones). Build gates M0 and M2 have passed (tags `m0-build`, `m2-build`). Decision D27:
a reviewed chunk may land before one that its card names, when it holds nothing of it. Decision D54: finished chunks land as one batch.

The last full check on main was green, on ec2641c8. Since then only papers have changed. README, CHANGELOG and one sentence of the guide of the
command line count as checked files, so `scripts/trace.py` says "the last full check ran on other code" until the next landing, which runs the
check anew. That is its only problem; every one of its 1,241 rows is in order.

The next steps in their order, with commands, open findings and the order of the reviews, stand in `.cache/briefs/RESUME.md` (only on this
computer). In short:

1. M4.8 (`build/M4.8-review`, d5f18cb2, in `.worktrees/M4.7-A`): both reviews are done. The whole run of the pilot has to be done once on
   exactly this commit, with a new `--out` folder. Until its results are stored, `test_the_stored_run_ended_as_the_plan_wants_it` is red.
2. `build/next-3` (1b9d032f, `.worktrees/join3`) holds M4.5, M4.6, M4.7, M4.8, M5.1, M5.4, M7.1 and M7.2, all reviewed. Its last full check,
   on 288d3db2, had 19 steps green and 3 red: the stored run of the pilot, one test of the terminal that is repaired since then and not run
   again, and `python/tests/harness_evolve/flaglab/test_lab.py`, which needs more than the 30 minutes that one test file may take. That file
   has to become faster or be split. Then the results of the pilot come in, the full check runs again, and the eight chunks land together.
3. Gate M3 (`build/gate-M3`, a876e59d) holds the own tools of the harness (`build/own-tools`). One Python test is red and its name is not
   known yet; the full check has not run. The own tools still miss one review.

| Branch | What | State |
|---|---|---|
| `build/M1.8` 3de93427 | jobs, snapshots, rewind | rounds 1 to 4, 9 and 10 done; helpers, `fork --files`, two tests with a real job (red) and the line of the terminal are open; then two reviews and gate M1 |
| `build/M5.3` 8e3bf6c9 | the harness changes its own program | written; quick runs of B1 and B3 passed, B2 was stopped in the middle, B4 has not run; then two reviews and the whole runs |
| `build/M5.5` b26da54c | overlay of a person, updates, export | written in the engine; tests of the export not green yet, its terminal command, guide and trace are missing; then two reviews |
| `build/own-tools-look` e6592378 | second look at Ring 0 for D61 and at the own tools | D61 and D62 had faults, repaired in four commits that nobody has reviewed yet; then the last review of the own tools, and into `build/gate-M3` |
| `build/M6.4` a637dd6f | WhatsApp | points 1 to 4 of the seventh part done, point 5 red, 6 to 9 not begun; then two reviews. No real account is ever paired here |
| `build/parts-in-use` b70982b2 | a run uses the grown parts | finished by its builder, needs two reviews |
| `build/after-M2` 3183e2df | repairs after gate M2 | needs its second look |
| `build/M5.2`, `build/spans`, `build/M8.4` | gap detector and `/grow`, spans of a turn, final report | built, each needs its reviewer; M8.4 lands after M4.8 |
| `build/desktop-ready` 1564430a | a second Cargo workspace for the check | goes into M7.7 |

Not begun: M5.6, M6.5, M7.3 to M7.7, M8.1, M8.2, M8.3, M8.5 and M8.6. An order for each one stands in `.cache/briefs/<chunk>-now.md`.

The whole plan was read against the work on 2026-12-25. These demands had been forgotten or belonged to nobody, and each has a place now
(the full list and the rows that each gate still has to bring stand in `.cache/briefs/PLAN-CHECK.md`):

- Scenario A3, the renderer check, was ordered with M5.3 and is not built. Scenario G2, a new structure such as a language grammar, is not
  built either. Gate M5 needs both.
- `docs/guides/RING0-REVIEW.md`, which the owner reads before sealing Ring 0, was written on 2026-12-25. Read it again when Ring 0 changes
  little any more. Writing it showed what has to be repaired before a seal: `policy/ring0.toml` does not name
  `defaults/permissions/default.toml`, which is compiled into the kernel, nor `crates/harness-tokenizer`, which runs in it, nor `evals/dev`
  and `evals/generator`, which the gate uses; the git hook sees neither a merge nor a rebase, and it runs from the disk and not from the last
  commit; "local" in the switch for automatic promotion means only "has the token of the owner".
- §15: the support bundle and the optional forwarding of spans to a collector (M7.3). Nothing clears old frames and spans yet (M6.5).
- §16.4 and H8: a kit for a new provider; Gemini and OpenRouter are named by the plan and have never been tried, not even with recorded answers.
- Found by reading the guides against the code: the arena cannot run this harness through its adapters `ours` and `ours-all-off`
  (`python/harness_eval/arena/adapters/ours.py` refuses the member `answer` of `run --json`, and `run` has no option `--all-off`); no command
  makes or starts a job with a time, collects corrections, reaches the notes, uses the voice or calls the curator; `doctor --json` shows the
  path of the app folder, and `.github/ISSUE_TEMPLATE/problem.yml` says that it shows none; `GOVERNANCE.md` is in `CODEOWNERS` and not in
  `policy/ring0.toml`; `schemas/README.md` speaks of generated types as if they were still to come.
- The further checks of H14 have no rows for M1, M2 and M5 to M8. `scripts/gate.py` does not ask for them, `scripts/trace.py --all` does.

- Nothing starts what has a time yet (the scheduler and the nightly work of the engine). The lasting program comes with M6.5.
- `fseventsd`, a service of macOS, grew to 132 GB of memory while the tests made and deleted very many files. Only a restart of the Mac
  empties it. The work that is committed is safe, and this is a good moment for a restart. Only the scratchpad below `/private/tmp` can be
  gone afterwards; it holds the half run of B2, which can be done again.

That Ctrl-Z really gives the terminal to a shell was tested only in memory (M1.9). The real screen recorder was never started, it needs the
permission of the owner (M3.5).

## Waits for the owner

The permission system of the build refused these steps, and nobody does them in another form before the owner has allowed them:

- One step of the review of M2.1 (2026-12-24): to end judged code together with its judge (`python/harness_eval/graders/processes.py` and a
  handler for the end signal in `python/harness_eval/ability/__main__.py`). Without it, judged code that never ends can live longer than the
  examiner when the examiner is stopped from outside. A test that shows it lies in `.cache/scratch/M2.1-review/`.
- One step of the search for stand-ins in the tests (2026-12-24): a small shell program that plays `npm`, `pnpm`, `yarn`, `bun`, `make` and
  `git`, `packages/runtime/test/support/programs.ts`, and the tests of learning (`packages/runtime/test/learning/`) with the real kernel and
  its sandbox, one of them with a dangerous command that the kernel has to refuse. Until then those tests keep their stand-ins, and the list
  `LATER` of the check names them.

## Incident of 2026-12-23, 16:24

A test of M1.2 sent SIGKILL to the owner's Terminal and to four programs of macOS (WiFiAgent, icdd,
AuthenticationServicesAgent and a netfs service). The warden, which ends a command after its kernel has died, asked
macOS what each process may not do. About a file that is not there macOS says "no" for everybody, and the
folder of the run was being removed at that moment. Since commit fc263f9 a signal goes only to a process with positive
proof (it began after the run, it is in a sandbox, the files of the run are whole), and only one program looks after a
folder at a time. No branch without that commit may run a test that starts a sandbox.

## Open problems

- The harness itself takes 51 ms of a turn in the middle and 79 ms at p95 on a computer that is busy with other work; the budget is
  50 ms at p95 (`docs/SPEED.md`). It has not been measured on a quiet computer yet.
