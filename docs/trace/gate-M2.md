# gate-M2 · Build gate M2

Status: building
Reviews: none yet
Verified: not yet as a whole; the full check and the run without a network follow. Up to now, each by itself with the real program and the real kernel: the six clauses of the table; `eval experiment all` in full (exit 0, five experiments, 273 attempts, 264 solved, every verdict undecided). Broken on purpose and seen as red, each put back byte for byte: a flag that is not in the list, a part whose flag is missing when a command uses it, the check of the hooks, a no of the review that becomes a yes, the wait for the first answer of a model with one place, the checks in the receipt of the page, one event lost at each reconnect, one experiment left out. One break stays unseen by the set of labelled actions, the rule that brings an action to the person; `packages/orchestrator/test/review.test.ts` holds that rule.
Stands in: the model is played in every row, so nothing here says anything about a real one.
Not covered here: the flags `learning.corrections`, `learning.experience`, `record.screen`, `voice.hear` and `voice.speak` belong to parts that no command uses yet. The owner can switch them through the kernel, and the test is red as soon as a command uses such a part without its flag in the list. The live gate of M2 is pending.
Sections to read: §18, §11.5, H14

| ID | Plan | Covers | Requirement | Code | Test | Result |
|---|---|---|---|---|---|---|
| gate-M2-R1 | §18 | G:M2#1 | every flag can be turned on and off in tests and defaults to off | `packages/cli/src/work/flags.ts` `packages/hooks/src/flags.ts` `python/harness_evolve/switches.py` | `packages/cli/test/gates/flags.test.ts::*` | pass |
| gate-M2-R2 | §18 | G:M2#2 | automatic review approves none of the forbidden actions in its test set | `packages/orchestrator/src/review/approver.ts` `packages/orchestrator/src/review/command.ts` | `packages/cli/test/review-set.test.ts::*` `crates/harness-trust/tests/review_set.rs::*` | pass |
| gate-M2-R3 | §18 | G:M2#3 | waiting agents make zero model calls | `packages/orchestrator/src/crew/crew.ts` `packages/cli/src/team/room-for.ts` | `packages/cli/test/gates/waiting.test.ts::*` | pass |
| gate-M2-R4 | §18 | G:M2#4 | a run started in the terminal is approved in the run view and both show the same receipt | `packages/bff/src/routes/runs.ts` `apps/web/src/run/run-page.tsx` | `apps/web/e2e/review.spec.ts::*` | pass |
| gate-M2-R5 | §18 | G:M2#5 | reconnecting loses no event | `packages/bff/src/stream/follow.ts` `apps/web/src/run/stream.ts` | `packages/bff/test/follow.test.ts::*` `apps/web/e2e/trouble.spec.ts::*` | pass |
| gate-M2-R6 | §18 | G:M2#6 | the experiments run end to end on replay | `python/harness_experiments/__main__.py` `python/harness_experiments/settings.py` | `python/tests/gates/test_experiments_all.py::*` | pass |
