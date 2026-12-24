# Handoff

Read this first after an interruption, then `git log --oneline -15` and `git status`.

## State

<!-- table:start -->
| Chunk | Title | Plan | Status | Merge |
|---|---|---|---|---|
| M0.1 | Repository | §3.2, §16, §17, §19 | done | 65ff4744988c |
| M0.2 | Contracts | H1, H2 | done | a35b09cf5808 |
| M0.3 | Test kit | §1.3, §11, H4 | done | 17027ce85982 |
| M0.4 | Arena runner | §11.1 to §11.4, H11 | done | a18303f66ccd |
| M0.5 | Tasks and graders | §11.2, §11.5 | done | 06ad820a909b |
| M0.6 | Baseline | §11.4 | done | 03b54c93fd99 |
| M1.1 | State and recovery | A, B, H1 | done | dd2b2bf26526 |
| M1.2 | Trust | §6, B | done | 2a8b8d7b4e98 |
| M1.3 | Runtime | §7.1, H4 | done | 678b80a8febb |
| M1.4 | Context | §7.3, H6 | done | 410c420d1424 |
| M1.5 | Tools | §7.2, §7.4, H4 | done | df9c1dd92936 |
| M1.6 | Edits and code intelligence | §7.5, H4 | done | 930b34fc0653 |
| M1.7 | Hooks | H5 | done | 6d631830ec95 |
| M1.8 | Interaction | §7.6 | building | - |
| M1.9 | Entry points | §7.7, H12 | done | c28846286520 |
| M2.1 | Model profiles | §8.1 | done | f05785a22bf9 |
| M2.2 | Router | §8.2, §8.5, H8 | done | d13cf2618b1a |
| M2.3 | Orchestration modes | §8.3, H4 | done | 714bc9ccbdc4 |
| M2.4 | Automatic approval review | §6.2, §7.6 | done | cc93b9a6063d |
| M2.5 | Background compaction | §7.3, §7.6, §8.4 | done | 9344a44afbb8 |
| M2.6 | External workers | §8.6 | done | daed341d27e8 |
| M2.7 | Run view | C, H1, H13 | done | 6dfa2f663711 |
| M2.8 | Experiments E1 to E5 | §11.6, H11 | done | 86cd60598927 |
| M3.1 | Memory vault | §9.1, H7 | done | f3da61a8bcf5 |
| M3.2 | Session search | §9.1 | done | 9e24d8d31bc0 |
| M3.3 | Corrections and `/learn` | §9.2 | done | e8863f2efda9 |
| M3.4 | Skills and Curator | §9.3, H9 | done | 1859fc5c0213 |
| M3.5 | Show me once | §9.2 | done | c560e8d3a3e2 |
| M3.6 | Distillation | §9.4 | done | 4d3fc6541040 |
| M4.1 | Observer | §10.1, H10 | done | 7e652aabe43e |
| M4.2 | Change contracts | §10.1, H10 | done | b76f669a6c92 |
| M4.3 | Promotion gate | §10.3, §11.4, H11 | not started | - |
| M4.4 | Shadow mode, canary, automatic promotion, automatic rollback, drift check | §10.1, §10.4, A, B | not started | - |
| M4.5 | Flag lab | §10.2 | not started | - |
| M4.6 | Radar | §10.2 | not started | - |
| M4.7 | Economics | §10.5, H10 | not started | - |
| M4.8 | Pilot | §11.5, §11.6 | not started | - |
| M5.1 | Plugin SDK | §12, H3 | not started | - |
| M5.2 | Gap detector | §10.7, H3 | not started | - |
| M5.3 | Core code pipeline | §10.8, H10 | not started | - |
| M5.4 | Homeostasis | §10.7 | not started | - |
| M5.5 | Overlay and upstream flow | §10.8, §16.2 | not started | - |
| M5.6 | Tokenizer growth | §11.5, H6 | not started | - |
| M6.1 | Cron | §13, H9 | done | 1dc342cf93fd |
| M6.2 | Channel interface | §13, C, H9 | done | 908285454a2e |
| M6.3 | Voice | §13, H9 | done | 7fd53ff1fd22 |
| M6.4 | WhatsApp plugin | §13 | not started | - |
| M6.5 | Away mode | §13 | not started | - |
| M7.1 | Full local API and replayable stream | C | not started | - |
| M7.2 | Studio shell | §14, D, H13 | not started | - |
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
  merges it after both reviews, with the full check.
- One gate: write `docs/trace/gate-M1.md`, then `scripts/gate.py M1`.
- The whole plan: `scripts/trace.py --all`.

## Team

Decision of the owner on 2026-12-24, about 17:50. It replaces the team table and the agent limit in plan §19.2:

- Beside the orchestrator three agents on Opus 5.6 and two on Haiku work at once, all with extra high effort. Reviewers count too.
- What a Haiku agent has built is always checked twice: by an agent on Opus that did not write it, and then by the orchestrator, who reads
  the change against the plan and runs the real thing. For high-risk chunks and Ring 0 it is two on Opus. A Haiku agent never reviews.
- The owner wants it faster: all places stay busy with chunks that do not depend on each other, what is ready
  lands before more is opened, and there are no review or mutation rounds beyond what the plan asks for.
- Everything else in §19 stays: nobody reviews their own work, and agents start no other agents.

## Work in progress

State of 2026-12-24, 23:15. Build gate M0 has passed (tag `m0-build`), 32 of 61 chunks are on main, M4.2 is the last one. Decision D27: a
reviewed chunk may land before one that its card names, when it holds nothing of it. The order of landing is M6.2, gate M2, M4.3, M4.4, M4.7,
then M4.5, M4.6 and M4.8, then M5.1 and what stands on it. Before each landing the branch gets main merged in. The briefs of all reviews
stand in `.cache/briefs/review-*.md`. A thing that a Haiku has built is always read by an Opus reviewer and by the orchestrator.

- Real tests (`build/real-tests`): no test may replace a function of ours. Full check green, main is merged in. A second reviewer reads it
  (`review-second.md`). It lands inside the next chunk.
- A repair of the sandbox (`build/sandbox-leftovers`, Ring 0): folders of runs whose kernel was killed while it removed them are taken away by
  the next kernel. First review done and repaired. It needs the second one (`review-second.md`), and lands inside the next chunk too.
- What a run has used (`build/used`, worktree `M4.4-B`, decision D48): the count of a flag and of a part stands with the end of its run.
  Built, without a full check. It joins M4.5 or M5.4.
- Gate M2 (`build/gate-M2`): built, full check green, waits for its review. Gate M3 (`build/gate-M3`): the learner is being completed.
- M6.2 (`build/M6.2`, channels): the second reviewer found eight points, one of them that a client that asks again got its wish done three
  times. They are repaired. Next: a look at the repair, then the landing.
- M4.3 (`build/M4.3`): the fixer is at the end of the list (`M4.3-fix.md`, decisions D45 and D46). Then the second review, one comparison of
  full size by hand, and the landing.
- M4.4 (`build/M4.4`): the second reviewer repairs what the first one found (`M4.4-B-findings.md`). M4.7 (joined with both in `join3`): built,
  waits for its two reviews.
- M4.5 (`build/M4.5`, flag lab): the first builder has finished, a reviewer has to complete it.
- M4.6 (`build/M4.6`, radar): the orchestrator has rebuilt it after twelve findings, two of them critical. It waits for its review and for the
  join with M4.4.
- M4.8 (`build/M4.8`, pilot): the orchestrator builds it. Four of the five stories of E6 are being played again in the worktree `pilot-run`,
  because the arm had answered for the wrong shop. The final run comes after the join with M4.3, M4.4, M4.7 and M4.6.
- M5.1 (`build/M5.1`, plugins) and M5.4 (`build/M5.4`, homeostasis): built, wait for reviewers who complete them. M5.2 (`build/M5.2`, `/grow`):
  its builder closes the open rows. M8.4 (`build/M8.4`, final report): built, waits for its review, lands after M4.8.
- M1.8 (`build/M1.8`, interaction): the finished part is on main with M1.9 (D30). Jobs, rewind and the renewal of a token are not built, see
  "Waits for the owner".
- Nothing starts what has a time yet (scheduler, gateway, the nightly work of the engine). The lasting program comes with M6.5.

That Ctrl-Z really gives the terminal to a shell was tested only in memory (M1.9). The real screen recorder was never started, it needs the
permission of the owner (M3.5).

## Waits for the owner

The permission system of the build refused these steps, and nobody does them in another form before the owner has allowed them:

- Three steps of M1.8 (2026-12-23): (1) the change of `crates/harness-kernel/src/table.rs` for background jobs, with the stop of one command
  and the renewal of a run token; (2) the pick of commit 0b1fa28 and the new file `packages/runtime/src/interaction/rewind.ts`; (3) the
  snapshots of the work tree with their tests. The rows M1.8-R2, R3 and R15 stay open until then, so M1.8, gate M1 and what depends on
  them cannot be finished. The unfinished text lies in `.cache/scratch/M1.8/`.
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
