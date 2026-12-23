# gate-M0 · Build gate M0

Status: building
Reviews: the orchestrator read every changed line of the tools against §13, §18 and §19 and approved them; the parts that the gate stands on (runner, graders, statistics, report, usage) had their own independent reviews in M0.4, M0.5 and M0.6. The gate tools themselves had one reader and no second independent one; they block and never allow, so a mistake in them stops a gate and opens none
Verified: the full check with exit 0, once as usual and once behind `scripts/no-network.sh`, whose probe shows before each run that no address and no name can be reached. Not verified: Linux
Sections to read: §18, §11.5, H14

The further checks H14:P0 are proven in `docs/trace/M0.3.md`.

| ID | Plan | Covers | Requirement | Code | Test | Result |
|---|---|---|---|---|---|---|
| gate-M0-R1 | §18 §11.4 | G:M0#1 | two identical replays agree and show no false "win": 828 attempts twice with the same outcomes, tokens, costs and digests of the evidence | `python/harness_eval/report/`, `python/harness_eval/stats/`, `evals/dev/arms/` | `python/tests/harness_eval/report/test_runs.py::test_two_replays_agree_and_show_no_false_win` | pass |
| gate-M0-R2 | §18 §11.4 | G:M0#2 | the deliberately worse candidate fails | `python/harness_eval/report/`, `python/harness_eval/stats/`, `evals/dev/arms/` | `python/tests/harness_eval/report/test_runs.py::test_the_deliberately_worse_arm_fails` | pass |
| gate-M0-R3 | §18 §11.3 | G:M0#3 | every grader rejects its known bad answers: ten or more for each of the 36 tasks, each by the check that it names | `evals/dev/tasks/`, `evals/frozen/tasks/`, `python/harness_eval/graders/` | `python/tests/harness_eval/graders/test_suite.py::test_every_task_passes_its_self_test`, `check:frozen-suite` | pass |
| gate-M0-R4 | §18 H8 | G:M0#4 | cost totals match the provider fixtures | `python/harness_eval/usage/` | `python/tests/harness_eval/usage/test_usage_dialects.py::test_every_fixture_case_gives_the_hand_calculated_numbers`, `python/tests/harness_eval/usage/test_usage_totals.py::test_a_cost_from_the_table_is_summed_when_every_call_has_one`, `python/tests/harness_eval/usage/test_usage_totals.py::test_the_price_of_a_known_model_is_computed_from_the_table` | pass |
| gate-M0-R5 | §18 §3 | G:M0#5 | a file without a manifest entry, a secret and a personal path each fail the check | `scripts/licenses.py`, `scripts/scan_private.py`, `scripts/check.sh` | `scripts/tests/test_licenses.py::test_unlisted_reused_file_fails`, `scripts/tests/test_scan_private.py::test_planted_secret_is_found`, `scripts/tests/test_scan_private.py::test_personal_path_is_found`, `scripts/tests/test_check.py::test_planted_problem_fails_the_check` | pass |
| gate-M0-R6 | §18 §13 | G:M0#6 | the demo runs with the network blocked, and the wall is proven by a probe before each run | `scripts/demo.sh`, `scripts/no-network.sh`, `scripts/harness_dev/network_probe.py` | `packages/testkit/test/run-demo.test.ts::the demo in other surroundings > passes in a clean profile, from a folder with spaces and Greek letters, without a network`, `scripts/tests/test_no_network.py::test_the_command_runs_without_a_network_and_its_end_is_passed_on`, `scripts/tests/test_no_network.py::test_the_probe_finds_a_way_that_is_open`, `check:demo` | pass |
