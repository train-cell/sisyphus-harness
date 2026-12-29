# What we took, and what we left out

The [plan](../docs/PLAN.md), section 3.1, names seven programs with what this project takes from each one and what it leaves out. This page says for every
point where it is today and which test shows it. `scripts/tests/test_taken.py` reads both: a point of the plan without a row here, a row without its
file and a test that is not there are red.

How a point got here is one of four words. **Package**: the program of the source, unchanged, at a pinned version. **Copied**: files of the source, changed by us and listed
in [MANIFEST.toml](MANIFEST.toml). **Behavior**: written anew here after what the source does, with none of its code. **Idea**: only the thought, from its public pages.

## Taken

| Source | Point of the plan | How | Where | Test |
|---|---|---|---|---|
| Pi | Tiny prompt and tool surface | Behavior | `packages/tools/src/prompt/` | `packages/tools/test/prompt.test.ts::holds for the system prompt and the six direct tools` |
| Pi | `pi-ai` providers | Package | `packages/runtime/package.json` | `packages/runtime/test/providers/conformance.test.ts` |
| Pi | `pi-agent-core` loop | Copied | `vendor/pi-agent/src/agent-loop.ts` | `packages/runtime/test/pi-agent/upstream.test.ts`, `packages/runtime/test/pi-agent/refuse.test.ts::runs nothing of a refused batch, calls no other hook, and answers each call` |
| Pi | `pi-tui` | Package | `packages/cli/package.json` | `packages/cli/test/tui/terminal.test.ts::stays whole when the window gets another size in the middle` |
| Pi | `pi-codemode` | Package | `packages/tools/package.json` | `packages/tools/test/code.test.ts::calls tools, filters, and only what it returns comes back` |
| Pi | `pi-mcp` | Package | `packages/mcp/package.json` | `packages/mcp/test/stdio.test.ts::gives its tools to the shelf, and answers in Greek and with data` |
| Pi | session tree | Behavior | `packages/cli/src/commands/sessions-tree.ts` | `packages/cli/test/sessions-tree.test.ts::gives each turn where the conversation goes on in two ways, with the run that wrote it and the way on` |
| Pi | extensions the agent can write itself | Behavior | `packages/organ-sdk/` | `packages/cli/test/parts/grown-tools.test.ts::is in use with the digest of its version, and the model finds it, calls it with Greek input, and reads the answer` |
| oh-my-pi | Anchored edits | Behavior | `crates/harness-edit/` | `crates/harness-edit/tests/anchors.rs::an_anchor_of_a_line_that_is_gone_or_doubled_is_refused` |
| oh-my-pi | LSP on every write | Behavior | `packages/tools/src/code-intel/` | `packages/tools/test/code-server.test.ts::only its own problems are named, by a server that is %s` |
| oh-my-pi | rules that fire only on a mistake | Behavior | `packages/context/src/background/` | `packages/cli/test/rules.test.ts::stops the answer, is added once, and the model answers again` |
| oh-my-pi | reading other harnesses' project files | Behavior | `packages/importers/` | `packages/importers/test/project.test.ts::come from both files, with the files that they name, each once` |
| oh-my-pi | `metaharness` benchmark manager | Behavior | `python/harness_eval/arena/` | `python/tests/harness_eval/arena/test_arena_runner.py::test_every_arm_starts_with_exactly_the_same` |
| Hermes | Memory | Behavior | `python/harness_memory/` | `crates/harness-ledger/tests/memory_search.rs::every_required_case_of_the_plan_is_found_composed_and_decomposed` |
| Hermes | skills from experience | Behavior | `packages/runtime/src/learning/` | `packages/runtime/test/learning/learner.test.ts::becomes a test and a proposal with its source turn, and nothing is switched on` |
| Hermes | Curator | Behavior | `python/harness_memory/` | `python/tests/harness_memory/test_curator.py::test_an_unused_skill_gets_stale_and_is_then_put_away` |
| Hermes | session search | Behavior | `crates/harness-ledger/` | `crates/harness-ledger/tests/entry_search.rs::a_past_turn_is_found_in_greek_and_english_with_its_exact_place` |
| Hermes | deferred tools | Behavior | `packages/tools/` | `packages/tools/test/deferral.test.ts::finds, loads and calls a tool` |
| Hermes | cron | Behavior | `packages/cron/` | `packages/cron/test/schedule/moments.test.ts::are in the time zone of the job` |
| Hermes | WhatsApp bridge | Behavior | `packages/gateways/src/whatsapp/` | `packages/cli/test/phone-task.test.ts::a text starts a run in an isolated branch, and the answer tells the summary, the checks, the diff and the reference` |
| Hermes | importers | Behavior | `packages/importers/` | `packages/cli/test/import.test.ts::copies exactly what got a yes, and shows each before the question` |
| Hermes | its A/B eval method | Behavior | `python/harness_eval/stats/` | `python/tests/harness_eval/arena/test_arena_plan.py::test_every_arm_takes_every_place_equally_often` |
| Codex | OS sandbox crates | Behavior | `crates/harness-trust/` | `crates/harness-trust/tests/sandbox.rs::files_of_the_home_and_of_others_are_closed` |
| Codex | `apply-patch` | Behavior | `crates/harness-edit/` | `crates/harness-edit/tests/edits.rs::a_patch_fits_exactly_or_at_one_other_place_and_says_so` |
| Codex | command rules with built-in tests | Behavior | `crates/harness-trust/src/rules/` | `crates/harness-trust/tests/rules.rs::one_wrong_example_refuses_the_whole_file` |
| Codex | automatic approval review | Behavior | `packages/runtime/` | `packages/cli/test/review-set.test.ts::that are forbidden stay so when the model always says yes` |
| Codex | Record & Replay idea | Idea | `packages/runtime/src/record/` | `packages/runtime/test/record/show-once.test.ts::is stored in the words that the person has edited, and only after their yes to these words` |
| Codex | app-server | Behavior | `packages/orchestrator/src/external/codex-talk.ts` | `packages/orchestrator/test/external/adapters.test.ts::codex hears a no to every question, and goes on` |
| Claude Code | stable cache prefix | Idea | `packages/context/` | `packages/context/test/replay-50.test.ts::have one prefix until the compaction, and one after it` |
| Claude Code | scripted workflows | Idea | `packages/orchestrator/` | `packages/cli/test/team-scripted.test.ts::asks agents, uses what they answer, and its last value is the answer of the task` |
| Claude Code | independent goal check | Idea | `packages/runtime/` | `packages/cli/test/until.test.ts::is not met by a test that somebody has bent, and the model hears that it has to put it back` |
| Claude Code | hooks | Idea | `packages/hooks/` | `packages/hooks/test/hooks.test.ts::%s asks its own hooks, in order, and writes each one down` |
| Claude Code | plugin evals | Idea | `packages/organ-sdk/` | `packages/organ-sdk/test/cases.test.ts::a case the plugin does not refuse as stated fails the battery and names the case` |
| Antigravity | planner + executor | Idea | `packages/cli/` | `packages/cli/test/plan-with.test.ts::lets one model plan and change nothing, shows the plan, asks, and gives it to the usual model` |
| Antigravity | `/learn` | Idea | `packages/runtime/src/learning/` | `packages/cli/test/learn.test.ts::learn on lets a lesson change what is in use as well as make a new part, and learn off takes only its two flags` |
| Antigravity | comments on deliverables | Idea | `apps/web/src/` | `apps/web/e2e/comments.spec.ts::on changes and on the plan go to the model as one instruction, and begin the next run of the session` |
| Antigravity | waiting agents that use no tokens | Idea | `packages/orchestrator/` | `packages/cli/test/gates/waiting.test.ts::a part that waits for the one place of its model sends no request while the other part holds it` |
| oh-my-opencode | Nothing. The license is not open source | Nothing | `reuse/MANIFEST.toml` | `scripts/tests/test_taken.py::test_files_come_only_from_the_four_open_sources` |

## Left out

| Source | Point of the plan | What is here instead | Test |
|---|---|---|---|
| Pi | No sandbox: tools run with the user's full rights | Every command runs behind the sandbox of the system, and without a sandbox that works none runs | `crates/harness-trust/src/sandbox/run/tests.rs::without_a_working_sandbox_nothing_runs`, `packages/cli/test/gates/one-effect.test.ts::a command that a person has allowed reaches no home, clipboard, keychain or network` |
| oh-my-pi | Large always-on tool set | Six direct tools within a budget of tokens. Every other tool is found when it is needed | `packages/tools/test/deferral.test.ts::is the six direct tools with both settings on` |
| Hermes | Dozens of channels inside the core | One channel, as a plugin. The program works without its folder | `packages/cli/test/gateway-without-plugin.test.ts::answers a program over the local API with a run` |
| Codex | Cloud dependency | The program works without a network, and no part leaves this computer until the person has set it up | `packages/cli/test/gates/always-on.test.ts::a message, its question, a voice note, a webhook, the local API and a job by the clock: no program tries to leave` |
| Claude Code | All code and prompts | None of its packages is in a lock file, and no file is listed as its own | `scripts/tests/test_taken.py::test_no_package_of_a_closed_program_is_locked`, `scripts/tests/test_licenses.py::test_foreign_notice_outside_vendor_needs_an_entry` |
| Antigravity | All code and prompts. Agent swarms by default | The same, and one agent works as long as nobody has switched anything on | `scripts/tests/test_taken.py::test_no_package_of_a_closed_program_is_locked`, `packages/orchestrator/test/way.test.ts::is one agent as long as nobody has switched anything on` |
| oh-my-opencode | Code, prompts, the "Sisyphus" agent | Nothing of it is named in the code. The working name of this project comes from the old story, and no agent has it | `scripts/tests/test_taken.py::test_nothing_in_the_code_names_the_source_that_gives_nothing` |

## What these tests cannot see

A sentence that somebody has copied by hand from a closed program, without its name and without a notice, is seen by a reader and not by a program. The people and agents who work here have
the rule not to do it ([CONTRIBUTING.md](../CONTRIBUTING.md)), and reviews look for it.
