# sections · Plan sections that no chunk builds on its own

Status: building
Reviews: not yet. First pass by the paper worker (branch build/paper). Rows here are for plan sections that have no card of their own. §10.8 is in M5.3 (R1 and R6 to R58), §16.2 is in M5.5 (R1 to R45), and the sections of §14, §15, Appendix C and §3.1 are in gate-M7.md and gate-M8.md.
Verified: nothing run for these rows. Test names are only pointers; the rows say which parts are open.
Not verified: every bullet of §5.2 as a run; the claims about worker stop and about the model in memory; the optional-worker fallback.
Sections to read: §5.2, §5.1, §5.3, §5.4

| ID | Plan | Covers | Requirement | Code | Test | Result |
|---|---|---|---|---|---|---|
| sections-R1 | §5.2 |  | Start a worker on demand, reuse it, and stop it when idle. Never push a user's loaded model out of memory | `packages/runtime/` (worker start), `packages/backends/` (oMLX and Ollama workers) | none named for the worker's stop when idle or for a loaded model; the kernel's own idle exit is in crates/harness-kernel/tests ("an idle kernel exits by itself when asked to") and is not the same thing | open: the worker's life cycle is not shown by a test on this branch |
| sections-R2 | §5.2 |  | One SQLite writer and one scheduler per profile; no extra queue or database until measurements show the need | `crates/harness-store/` (the writer), `python/harness_evolve/` (scheduler) | M6.1-R9 (one scheduler at a time holds the lease; a row of the chunks, not a §5.2 test) | open: no test names "one writer" for the profile; the lease test is in M6.1 (building) |
| sections-R3 | §5.2 |  | The user's work always comes before indexing, cron and trials. Text updates are grouped, big outputs travel as handles, queues have limits | `packages/cli/src/trace/` (tool outputs as handles) | `packages/cli/test/trace/tool.test.ts::a long output has its whole size, the size of the part that the model got, and the handle of all of it` (the handle part); the priority of the user's work over indexing, cron and trials is not named by a test | open: the handle part is named; the priority and the grouping of text updates are not |
| sections-R4 | §5.2 |  | If an optional worker fails, only its feature is reduced, visibly. If isolation or a required check fails, the action that needs it stops | `packages/runtime/`, `crates/harness-guards/` | none named here | open: not shown on this branch |
