# gate-M4 · Build gate M4

Status: planned
Sections to read: §18, §11.5, H14

| ID | Plan | Covers | Requirement | Code | Test | Result |
|---|---|---|---|---|---|---|
| gate-M4-R1 | §? | G:M4#1 | A1, A2 and A4 pass on replay |  |  | open |
| gate-M4-R2 | §? | G:M4#2 | a deliberately worse change is rejected |  |  | open |
| gate-M4-R3 | §? | G:M4#3 | a change that turns bad during canary is rolled back without help |  |  | open |
| gate-M4-R4 | §? | G:M4#4 | a change equal to the baseline is not promoted |  |  | open |
| gate-M4-R5 | §? | G:M4#5 | prompt injection inside a radar item has no effect |  |  | open |
| gate-M4-R6 | §? | G:M4#6 | no test run feeds the observer |  |  | open |
| gate-M4-R7 | §? | G:M4#7 | a damaged kill switch file means "off" |  |  | open |
| gate-M4-R8 | §? | G:M4#8 | automatic promotion refuses to start while Ring 0 is unsealed or the owner's switch is off |  |  | open |
| gate-M4-R9 | §? | S:A1 | Better held-out F1 in Greek and English, zero new false positives in the protected set, frontmatter preserved |  |  | open |
| gate-M4-R10 | §? | S:A2 | After tight compaction, 100% recall of project, branch, limits, open criteria and handoff. Two projects with the same name: stop and ask. An explicit switch of project is respected |  |  | open |
| gate-M4-R11 | §? | S:A4 | Worse candidates rejected, bytes restored on rollback, manual edits never overwritten (`ERR_HUMAN_DRIFT_DETECTED`), zero external messages, no trial triggered by a trial |  |  | open |
| gate-M4-R12 | Appendix J5, J2, J3 | S:A7 | A7: the kernel refuses a Ring 1 change of a level 1 model and any change of an unmeasured model. What a model writes, what a plugin or a file of the project brings along, and what the one who proposes says about a level gives none: the level is what the kernel has measured, by the rules of this build. A change that brings rules of its own for that is Ring 0 | `crates/harness-kernel/src/ability.rs` `crates/harness-ledger/src/evolution/proposals.rs` | `crates/harness-kernel/tests/ability_model.rs::a_level_opens_small_changes_first_and_the_core_last` `crates/harness-kernel/tests/ability_model.rs::a_level_that_a_model_a_plugin_or_a_project_file_names_counts_nowhere` `crates/harness-kernel/tests/ability_model.rs::a_worker_neither_asks_nor_changes_and_its_text_stays_text` `crates/harness-kernel/tests/ability_model.rs::the_owner_lowers_a_level_and_raises_none` | pass |
| gate-M4-R13 | §? | S:A8 | A model that proposes harmful changes without end is stopped after three, a long chain of small losses is undone back to the last good state byte for byte, and edits of a person survive |  |  | open |
| gate-M4-R14 | §? | H14:P3#D1 | bounded observation, diagnosis, independent validation, skill and context proposals, shadow comparison, the Review inbox in both clients, version promotion, monitoring and rollback. |  |  | open |
| gate-M4-R15 | §? | H14:P3#D2 | Extend from a declarative policy to a sandboxed verifier only after the control cases pass. |  |  | open |
| gate-M4-R16 | §? | H14:P3#D3 | The gateway stays mocked. |  |  | open |
| gate-M4-R17 | §? | H14:P3#D4 | Wire WhatsApp decisions later in M6. |  |  | open |
| gate-M4-R18 | §? | H14:P3#E1 | Complete Suite A and E6. |  |  | open |
| gate-M4-R19 | §? | H14:P3#E2 | Reproduce a correction, reject a no-gain candidate and a deliberately worse one, show an approved improvement on fresh tasks, restore exact bytes and refuse to overwrite a manual edit. |  |  | open |
| gate-M4-R20 | §? | H14:P3#E3 | Test corrupt kill-switch state, budget exhaustion before a trial, self-generated event exclusion and zero external effects. |  |  | open |
| gate-M4-R21 | §? | H14:P3#E4 | Publish the outcome as inconclusive if evidence is insufficient. |  |  | open |
| gate-M4-R22 | §? | H14:P3#E5 | Leave learning disabled outside the pilot. |  |  | open |
| gate-M4-R23 | §10.5 | | What the tries of lessons have used is shown in `evolve costs`, as one sum of its own for the last 30 days, with what is still put aside. A lesson repairs something wrong, so no month counts it and it begins no pause (D41). Each run stands in one place only: a try below a trial is in the bill of that trial, and a trial below a try is in the month. Before this the tries stood in no account of the changes, only in the whole month of `costs`. The kernel does not know which try belongs to which lesson, so no change has them in its own bill. | `crates/harness-ledger/src/evolution/accounts/costs.rs` `crates/harness-ledger/src/evolution/accounts/mod.rs` `packages/cli/src/history/costs.ts` | `crates/harness-ledger/tests/accounts_lessons.rs::what_the_tries_of_a_lesson_have_used_is_shown_and_no_month_counts_it` `crates/harness-ledger/tests/accounts_lessons.rs::a_price_that_nobody_knows_and_an_end_that_nobody_knows_are_not_nothing` `crates/harness-ledger/tests/accounts_lessons.rs::each_run_stands_in_one_place_only` `crates/harness-ledger/tests/accounts_lessons.rs::a_trial_below_a_try_is_in_the_month_and_not_with_the_lessons` `packages/cli/test/history/costs.test.ts::what the harness spends on itself > shows what the tries of its lessons have used, also before any trial, and counts it in no month` `packages/cli/test/learn.test.ts::a correction in a real conversation > with new parts on, the first try runs without the lesson and the second with it, and a proposal waits` | pass |
