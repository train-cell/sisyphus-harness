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
| M1.8 | Interaction | §7.6 | done | 748bc1872bb2 |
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
| M5.2 | Gap detector | §10.7, H3 | done | cbcf2a26984f |
| M5.3 | Core code pipeline | §10.8, H10 | done | 99032c09368c |
| M5.4 | Homeostasis | §10.7 | done | 37278436f255 |
| M5.5 | Overlay and upstream flow | §10.8, §16.2 | done | dd6142e8226d |
| M5.6 | Tokenizer growth | §11.5, H6 | done | 45de3905b20e |
| M6.1 | Cron | §13, H9 | done | d4bd1e310ca4 |
| M6.2 | Channel interface | §13, C, H9 | done | 791927698d74 |
| M6.3 | Voice | §13, H9 | done | dbdac319c799 |
| M6.4 | WhatsApp plugin | §13 | done | 086379ed400c |
| M6.5 | Away mode | §13 | done | 1e315f0d9bce |
| M7.1 | Full local API and replayable stream | C | done | 02f73ed643f5 |
| M7.2 | Studio shell | §14, D, H13 | done | 2cc71774d707 |
| M7.3 | History, time travel and traces | §14, §15, H13 | done | ee63e6d491d3 |
| M7.4 | Learn page and evolution lab | §14, H13 | done | 57962505d713 |
| M7.5 | Memory, skills, cron, models, channels and settings pages | §14 | done | d4e042a5efac |
| M7.6 | Mobile `/m` | H13 | done | 937e15db90c5 |
| M7.7 | Desktop app | §14, H13 | done | f1cfe06ee331 |
| M8.1 | Installers | §16.6 | done | ea30ac1b4918 |
| M8.2 | Extra organs | H9 | done | 8fb433aeb076 |
| M8.3 | Documentation | §16 | done | 986a01adb406 |
| M8.4 | Final Arena report | §11 | done | 1675142d94e0 |
| M8.5 | Windows | B | done | 19bfe102b99a |
| M8.6 | Plugin hub | §12, §16.5 | done | 5acdf82e9307 |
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

- The local `main` is where chunks land, as before. Since 2026-12-27 GitHub gets it as the branch `version-0.5`:
  `git push origin main:version-0.5`. The owner chose the name, because the MVP is not reached yet. The branch `version-0` stays where it is,
  at the state of 2026-12-26 (78de4ee3f), and gets nothing new. Push after a landing, when `scripts/trace.py` has no problem but the one named
  below, and never with `--force`.
- `main` on GitHub belongs to the owner, and only the owner merges into it. Pull request 2 leads from `version-0` to it and is open.
  `version-0.5` holds all of it and goes on from there. After a merge: `git fetch origin && git merge --ff-only origin/main`, then go on. When
  something has landed here since the pull request, that is refused; then join it with an ordinary merge, `git merge origin/main`, and never with a rebase.
- Tags of build gates go up one by one: `git push origin m1-build`. Never all tags or all branches at once.
- Before each push the whole history that goes up is looked through for private data, not only the last state: `scripts/scan_private.py` reads files,
  and a commit that took something away still holds it.
- Sixteen unfinished branches (`build/...`) are there too, as a copy of 2026-12-27 that the owner has asked for. The branches on this computer have gone on since, and those are the ones that count.
- Every commit has the owner as author and committer (D66): git takes the name and the GitHub address from the owner's own settings, and this
  repository sets no other name. No line about a tool ends a message. All old commits were rewritten that way once, on 2026-12-25; that one push was
  forced, on the owner's word. An old hash finds its new one in `.cache/commit-map.tsv`, and whoever merges an old hash brings the old history back.
- Before the repository is opened to others: put the real account into
  `.github/CODEOWNERS`, switch on Actions and private vulnerability reports, and read `docs/HANDOFF.md` and `docs/trace/` as a stranger would.

## Team

Decision of the owner on 2026-12-24, about 17:50. It replaces the team table and the agent limit in plan §19.2:

- Beside the orchestrator agents on Opus 5.6 and on Haiku work at once, all with extra high effort. Reviewers count too. The owner began
  with three on Opus and has added one after the other since; on 2026-12-26 they are nine, and three on Haiku.
- What a Haiku agent has built is always checked twice: by an agent on Opus that did not write it, and then by the orchestrator, who reads
  the change against the plan and runs the real thing. For high-risk chunks and Ring 0 it is two on Opus. A Haiku agent never reviews.
- The owner wants it faster: all places stay busy with chunks that do not depend on each other, what is ready
  lands before more is opened, and there are no review or mutation rounds beyond what the plan asks for.
- Everything else in §19 stays: nobody reviews their own work, and agents start no other agents.

## Work in progress

State of 2026-12-30, after the landing of the last nine chunks. All 61 chunks are on main. Build gates M0 to M4 have passed
(tags `m0-build` to `m4-build`). Decision D27: a reviewed chunk may land before one that its card names, when it holds nothing of it.
Decision D54: finished chunks land as one batch, all or none. The last full check was green, on ea30ac1b4918: 27,104 tests. The last
run of the tests without a network (all but those of the browser) was on e7b0306c17de: 15,814 tests. README and CHANGELOG have changed since then, and they
count as checked files, so `scripts/trace.py` says "the last full check ran on other code" until the next landing.

The next steps, in short: the build gates M5 to M8, the final audit, a
check in a fresh clone, one large verification beside other harnesses, and `docs/MORNING-REPORT.md`.

| Branch | What | State |
|---|---|---|
| `build/gates` | the pages of the gates M5 to M8, the rounds of improvement (`docs/IMPROVEMENTS.md`), what the final audit repaired, and a job for the clock that the harness proposes when the same task comes again and again | joined, lands next |
| `build/g2-critic` | scenario G2: a reader for a language that the harness did not know, with a critic of its own | played whole and stored; lands with the gates |

Known, and good to know before the next work:

- The final audit is at work; what it found and what is open will stand in `docs/FINAL-AUDIT.md`.
- `docs/guides/RING0-REVIEW.md` is for the owner, before Ring 0 is sealed. Read it again when Ring 0 changes little any more. "Local" in the switch for automatic
  promotion still means only "has the token of the owner".
- No provider on the internet was ever asked. Gemini and OpenRouter are named by the plan and were tried with played answers at most.
- That Ctrl-Z really gives the terminal to a shell was tested only in memory (M1.9). The real screen recorder was never started, it needs the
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

These things were not refused, and they wait for the owner's word too:

- A review of M5.6 ran tests with a release kernel by mistake (2026-12-26, 23:45). A release kernel keeps secrets in the login keychain, so a
  made-up entry `cloud-key` of the service `dev.localhost.sisyphus` may be there. Nobody has looked or deleted.

## Incident of 2026-12-23, 16:24

A test of M1.2 sent SIGKILL to the owner's Terminal and to four programs of macOS (WiFiAgent, icdd,
AuthenticationServicesAgent and a netfs service). The warden, which ends a command after its kernel has died, asked
macOS what each process may not do. About a file that is not there macOS says "no" for everybody, and the
folder of the run was being removed at that moment. Since commit fc263f9 a signal goes only to a process with positive
proof (it began after the run, it is in a sandbox, the files of the run are whole), and only one program looks after a
folder at a time. No branch without that commit may run a test that starts a sandbox.

## Open problems

- The harness itself takes 58 ms of a turn in the middle and 91 ms at p95 at a load of 4 on 18 cores; the budget is
  50 ms at p95. The first whole screen of the terminal takes 459 ms at p95 for 500, and more than 500 under load (`docs/SPEED.md`).
