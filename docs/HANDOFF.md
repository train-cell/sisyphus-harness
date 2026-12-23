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
| M1.8 | Interaction | §7.6 | not started | - |
| M1.9 | Entry points | §7.7, H12 | not started | - |
| M2.1 | Model profiles | §8.1 | not started | - |
| M2.2 | Router | §8.2, §8.5, H8 | not started | - |
| M2.3 | Orchestration modes | §8.3, H4 | not started | - |
| M2.4 | Automatic approval review | §6.2, §7.6 | not started | - |
| M2.5 | Background compaction | §7.3, §7.6, §8.4 | not started | - |
| M2.6 | External workers | §8.6 | not started | - |
| M2.7 | Run view | C, H1, H13 | not started | - |
| M2.8 | Experiments E1 to E5 | §11.6, H11 | not started | - |
| M3.1 | Memory vault | §9.1, H7 | not started | - |
| M3.2 | Session search | §9.1 | not started | - |
| M3.3 | Corrections and `/learn` | §9.2 | not started | - |
| M3.4 | Skills and Curator | §9.3, H9 | not started | - |
| M3.5 | Show me once | §9.2 | not started | - |
| M3.6 | Distillation | §9.4 | not started | - |
| M4.1 | Observer | §10.1, H10 | not started | - |
| M4.2 | Change contracts | §10.1, H10 | not started | - |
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
| M6.1 | Cron | §13, H9 | not started | - |
| M6.2 | Channel interface | §13, C, H9 | not started | - |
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

Decision of the owner on 2026-12-23. It replaces the team table and the agent limit in plan §19.2:

- Every agent runs on Opus 5.6 with extra high effort, builders and reviewers alike. No Haiku agent is
  started, and none of the earlier ones is resumed, because it would keep its model.
- At most two agents run at once beside the orchestrator, reviewers included (the owner's word at about 23:10, because the usage is high;
  it was five before). It stays two until the owner says another number. The two places go first to what holds up the most: M1.2, then
  the bench of M1.9 and the second look at M1.8.
- The owner wants it faster: all places stay busy with chunks that do not depend on each other, what is ready
  lands before more is opened, and there are no review or mutation rounds beyond what the plan asks for.
- Everything else in §19 stays: nobody reviews their own work, high-risk chunks and Ring 0 get two
  independent reviews, and agents start no other agents.

## Work in progress

State of 2026-12-23, 23:10. Build gate M0 has passed (tag `m0-build`), 10 of 61 chunks are on main, M6.3 is the last one.
The order of landing is M1.2, M1.5, M1.7, M1.6, then M1.8 and M1.9. M3.1, M3.2, M3.4 and M3.6 are ready apart from that and
may land after M1.2 (decision D27).

- M1.2 (`build/M1.2b`, trust and guards): the last look of the second reviewer at f2b0646 found one blocker (a folder that is moved
  into the project can bring its own `.git`) and more points, seven in all. They are being repaired, with the cause of the unreliable
  test `away.rs::the_program_has_no_open_file_of_its_owner`. Then the same reviewer looks again.
- M1.5 (`build/M1.5`) and M1.7 (`build/M1.7`): reviewed and merged with f2b0646. Each lands after M1.2, with its next head.
- M1.6 (`build/M1.6`, edits and code intelligence): both reviews and all repairs are done (da0725c). Its full check failed only at the
  unreliable test of M1.2, so it needs a green one with the next head of M1.2.
- M1.8 (`build/M1.8`, interaction): the eight points of the second Ring 0 review are repaired (65f2d03); that reviewer still has to
  look at the repairs (stopped at the start, because only two agents may run). Jobs, rewind and the renewal of a token are not built, see "Waits for the owner". Migration 4 has a new column.
- M1.9 (`build/M1.9`, entry points): every command of H12 works over the real kernel, with the offline demo, `eval compare`, the guide
  `docs/guides/CLI.md` and `docs/SPEED.md`; its review was stopped in the
  middle and has unsaved repairs in the worktree. Beside it: the terminal interface (`build/M1.9-tui`, 30c8d8e, nearly done: trace
  and full check are missing) and the hardware bench of Appendix J (`build/M1.9-bench`, first review repaired, second one running). Then: join both,
  measure the speed on a quiet computer, full check, second review of its Ring 0 part.
- M2.1 (`build/M2.1`, stacked on `build/M1.9`): the profile store, the facts of a model, the profile of a run and the requests with a key
  through the kernel (`provider.*`) are there. Open: the probe suite and the model bench J2, which needs the bench branch, the trace,
  the full check and two reviews.
- M3.1, M3.2, M3.4 (`build/M3.4`) and M3.6 (`build/M3.6`): reviewed and repaired.
- M6.1 (`build/M6.1`, scheduler): the findings of the second review are repaired (5bcacb2); that reviewer has to look at the repairs.

## Waits for the owner

The permission system of the build refused three steps of M1.8 on 2026-12-23, and nobody does them in another form before the
owner has allowed them: (1) the change of `crates/harness-kernel/src/table.rs` for background jobs, with the stop of one command and the
renewal of a run token; (2) the pick of commit 0b1fa28 and the new file `packages/runtime/src/interaction/rewind.ts`; (3) the snapshots of
the work tree with their tests. The rows M1.8-R2, R3 and R15 stay open until then, so M1.8 and everything that depends on it cannot
land. The unfinished text lies in `.cache/scratch/M1.8/`.

## Incident of 2026-12-23, 16:24

A test of M1.2 sent SIGKILL to the owner's Terminal and to four programs of macOS (WiFiAgent, icdd,
AuthenticationServicesAgent and a netfs service). The warden, which ends a command after its kernel has died, asked
macOS what each process may not do. About a file that is not there macOS says "no" for everybody, and the
folder of the run was being removed at that moment. Since commit fc263f9 a signal goes only to a process with positive
proof (it began after the run, it is in a sandbox, the files of the run are whole), and only one program looks after a
folder at a time. No branch without that commit may run a test that starts a sandbox.

## Open problems

- The harness itself takes 51 ms of a turn in the middle and 79 ms at p95 on a computer that is busy with other work; the budget is
  50 ms at p95 (`docs/SPEED.md` on `build/M1.9`). It has not been measured on a quiet computer yet.
