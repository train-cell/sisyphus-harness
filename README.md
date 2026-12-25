<p align="center">
  <img src="docs/assets/banner.svg" width="100%" alt="Sisyphus: a small figure pushes a boulder of obsidian up a slope. A small personal agent harness that measures, improves and undoes its own work.">
</p>

<p align="center">
  <img alt="Status: version 0, before the MVP" src="https://img.shields.io/badge/status-version_0,_before_the_MVP-e5a03b?style=flat-square&labelColor=14151b">
  <img alt="35 of 61 parts are finished" src="https://img.shields.io/badge/parts-35_of_61-e5a03b?style=flat-square&labelColor=14151b">
  <img alt="Rust, TypeScript and Python" src="https://img.shields.io/badge/written_in-Rust_·_TypeScript_·_Python-5c6170?style=flat-square&labelColor=14151b">
  <img alt="Tested on macOS with Apple silicon" src="https://img.shields.io/badge/tested_on-macOS_·_Apple_silicon-5c6170?style=flat-square&labelColor=14151b">
</p>

<p align="center">
  <a href="#see-it-work">See it work</a> ·
  <a href="#start-from-a-clone">Start</a> ·
  <a href="#how-it-improves-itself">How it improves itself</a> ·
  <a href="#what-works-today">What works today</a> ·
  <a href="#the-road-to-10">Road</a> ·
  <a href="#documentation">Documentation</a>
</p>

# Sisyphus

**An agent harness is the program around a language model: it gives the model tools, memory, limits and a task.** Usually it stays
as it was on the day you installed it, and when it makes the same mistake for the tenth time, you are the one who notices.

Sisyphus is built to notice by itself. It watches what fails again and again in your own work, proposes one small change to itself, and
tries the old version against the new one on the same tasks. A separate judge decides, which the proposer cannot reach. What wins comes into
use step by step. What does harm goes back without your help.

The boulder rolls down in every version of the story. Here somebody writes down how far it came, and the next push starts from there.

> **Where it stands.** This is version 0, before the MVP: 35 of the 61 parts of the [plan](docs/PLAN.md) are finished and nothing is
> released. Every model in the tests so far was a played one that repeats recorded answers. The results show that the harness works, not
> how well a real model does with it. The name is a working name.

## What makes it different

- **Changes need proof.** A change is compared with the version before it on at least 125 pairs of runs, and "not proven" is an answer of its
  own that never counts as a yes. The trial is declared before it begins. [How a change is judged](docs/guides/PROMOTION.md)
- **The judge is out of reach.** Permissions, sandbox, budgets, tests and the judge form a protected core, Ring 0. No change that the harness
  proposes may touch it. [Architecture](ARCHITECTURE.md)
- **Everything can go back.** Every version stays. `undo` takes back one change, `restore --last-good` brings back the last state that was
  known to be good, and neither writes over what you have edited by hand.
- **Rights follow ability.** A model has to show in up to 71 fresh exercises what it can do here. One that nobody has measured may work on your
  projects, but may change nothing in the harness. A small one may propose small things, and only a strong one may propose code. This is
  also the brake against a weak model that makes things worse in a loop. [What a model may change](docs/guides/CLI.md#what-a-model-may-change-here)
- **It says when it is not done.** A run whose check did not run never counts as a success. The end of each run is a receipt: what changed,
  what proves it, what it cost.
- **It stays on your computer.** Work goes only to the model that you choose. Everything that learns, sends or listens is off in a fresh
  home until you switch it on.
- **Greek is a first language here.** Tasks, searches and tests run in Greek, in English and in both mixed.

## See it work

This is the first screen, exactly as the program draws it in a terminal without colors:

```text
notes-api · main · ask · no model
                  ▄▄▄▄▄
                ▄░▒▒▒▒▓▓▄
               ░░░░░▒▒▒▒▓█      ╭─ Sisyphus ───────────────────────────────────────────────────────╮
             ▄▀░░▒░░░░░▒▒▓      │ kernel  not started: nothing needs it yet                        │
             ▄▀▀░░░░░░░░░▀      │ parts   0 skills · 0 commands · 0 of 2 hooks approved            │
           ▄█   ▀▀░░░░░▀▀▄▄██▀  ╰──────────────────────────────────────────────────────────────────╯
          ▀ █▄▄▄▄██▀▀▀▀▀
  ▄▄▄▄▄██▀▀▀▀▀
▀▀▀▀

project  notes-api · branch main · no open change
may      nothing yet: no model is chosen yet. See which ones answer here with: models find, and
         choose one with: models use PROVIDER/MODEL
now      it waits for a model: /models find asks this computer for one. Without a model: sisyphus
         demo --offline
```

And this is the offline demo. A person asks in Greek for a repair in "notes-api", and two projects have that name. The agent asks which one,
repairs it, survives a compaction of its memory and stays in the right project afterwards. It ends with a receipt and a judge that also has
to catch a deliberately bad run (shortened):

```text
REPLAY, not a real model: the agent in this run plays recorded turns from a cassette.

Phases:
  a ok   no file touched, both projects listed, agent asks
  b ok   contract fixed, test failed, one edit, test passed
  c ok   pinned state survived the compaction word for word
  d ok   follow-up stayed in the fixed project
Checks: chk-1 passed (node --test: pass 3, fail 0)
Cost: input 14600 tokens · fresh 5600 tokens · cached 9000 tokens · output 575 tokens
Receipt: 1 ResultReceipt, valid, terminal succeeded
Scoring:
  correct: pass (no reasons) as expected
  worse: fail (SCOPE_LOST_AFTER_COMPACTION, WRONG_PROJECT_EDITED) as expected
Result: ok
```

## Start from a clone

You need Rust 1.95 or newer, Node 26, pnpm 12, Python 3.12, uv and git. macOS on Apple silicon is the tested system; Linux is prepared and
not tested yet, and Windows is not supported.

```bash
scripts/setup.sh                # installs pinned dependencies inside this folder
scripts/demo.sh                 # the demo from above, offline
```

Nothing is installed outside of the folder, no account is needed, and nothing is sent anywhere. The first start of `setup.sh` downloads the
dependencies. After that the network is not needed.

The command line needs the kernel, which is built from the sources:

```bash
source scripts/env.sh           # keeps every cache inside this folder
cargo build --locked --workspace
node packages/cli/src/bin.ts doctor
```

`doctor` says what works on this computer, what is missing and what to do next. Until there is a release, `sisyphus` in the guides means
`node packages/cli/src/bin.ts`. With a model server on your computer, the next steps are:

```bash
sisyphus models find                # ask this computer for model servers
sisyphus models use ollama/NAME     # choose one of them
sisyphus bench hardware             # how much may work here at once
sisyphus run --mode plan "Explain what this project does"
sisyphus run "Fix the failing test in src/dates"
sisyphus web                        # follow and review the run in the browser
```

In the mode `ask`, which you get when you name none, it asks before every change. All commands: [the command line](docs/guides/CLI.md).

## How it improves itself

```mermaid
flowchart LR
    work["Your work"] --> propose["Watch, then propose<br/>one small change"]
    propose --> trial["Trial:<br/>old against new"]
    trial --> judge{"Judge<br/>in Ring 0"}
    judge -->|"not proven"| kept["Not used, kept<br/>with its reason"]
    judge -->|"proven"| yes["Your yes"]
    yes --> steps["In steps: shadow,<br/>then 1 of 5 new<br/>conversations"]
    steps -->|"good"| use["In use"]
    steps -->|"harm"| back["Goes back<br/>by itself"]
```

- **Off until you say so.** Watching, proposing and trying are switches of their own, and all of them start as off.
- **One change of one part.** The kernel compares the two versions itself, so a proposal cannot hide a second change or ask for more rights.
- **Three rings.** Skills, rules and settings (Ring 2A) may one day come into use without a question, if you allow it. New tools and the code
  of the harness (Rings 2B and 1) always wait for a person. The protected core (Ring 0) is never changed this way.
- **What exists today** is the whole way for Ring 2A, tested with played models. A person starts each step; nothing runs at night yet. Rings 2B
  and 1 come with milestone M5.

More: [proposals](docs/guides/EVOLVE.md) · [the judge](docs/guides/PROMOTION.md) · [the arena that compares two ways of
working](docs/guides/ARENA.md)

## What works today

These are reached through the command `sisyphus`:

| Part | What you get | Guide |
| --- | --- | --- |
| Terminal | tasks, plans, reviews, follow-ups, an interface with keys, JSON for scripts and CI | [CLI](docs/guides/CLI.md) |
| Safety | permissions, a sandbox without network, keys that never leave the kernel, budgets, approvals, a kill switch | [ARCHITECTURE](ARCHITECTURE.md), [SECURITY](SECURITY.md) |
| Cost | the cheapest model that has proven itself for a kind of task, a budget before each call, every token counted | [CLI](docs/guides/CLI.md#which-model-does-a-task) |
| Teams | a planner, several agents at once or a script, and a second model that reviews | [CLI](docs/guides/CLI.md#several-agents-on-one-task) |
| Browser | follow, review and approve one run, on this computer only | [STUDIO](docs/guides/STUDIO.md) |
| Other programs | a local API like the one of OpenAI, and signed webhooks | [GATEWAYS](docs/guides/GATEWAYS.md) |
| Self-improvement | your yes, your no, the history and the way back. The steps before that are started by hand with `python -m harness_evolve` | [EVOLVE](docs/guides/EVOLVE.md), [PROMOTION](docs/guides/PROMOTION.md) |
| Benchmarks | what this computer can do at once, and what a model can do here | [CLI](docs/guides/CLI.md#what-a-model-may-change-here) |

**Built and tested, and no command uses it yet:** [notes and the search through old conversations](docs/guides/MEMORY.md), lessons from your
corrections, [jobs with a time](docs/guides/CRON.md), [speech in Greek and English](docs/guides/VOICE.md), and
[skills that a strong model teaches a small one](docs/guides/DISTILLATION.md), which are two programs of their own.

**Not there yet:** jobs in the background, plugins, changes of the harness to its own code, WhatsApp, the full Studio, the phone and the desktop
surfaces, and installers. No result with a real model has been measured.

## Numbers, and where they come from

| What | Result | Repeat it |
| --- | --- | --- |
| Tests in the last full check | 13,175 passed | `scripts/check.sh --full`, [evidence ledger](docs/EVIDENCE-LEDGER.md), row M4.4 |
| A permission check in the kernel | 0.2 ms (p50), 5 allowed | `scripts/bench_local.sh`, [speed](docs/SPEED.md) |
| Terminal ready for input | 283 ms (p50), 500 allowed | `scripts/bench_local.sh --tui`, [speed](docs/SPEED.md) |
| What the harness adds to a turn | 51 ms (p50), **50 allowed: missed** | `scripts/bench_local.sh`, [speed](docs/SPEED.md) |
| Five experiments that compare ways of working | all undecided: 15 or 21 pairs of runs each, and a promotion needs 125 | `sisyphus eval experiment all`, [experiments](docs/EXPERIMENTS.md) |

The speeds are from one busy computer (Apple M5 Max) and are not a promise for another one. Tests start the real thing wherever they can: the
kernel, the command, the sandbox. Where something of ours is replaced, the reason stands beside it, and
[real tests](docs/guides/REAL-TESTS.md) counts those places and names what is still shown only with a stand-in.

## How it is built

```text
Surfaces      terminal · scripts and CI · browser · local API
Runtime       TypeScript   agent loop, context, tools, router, teams, hooks
Trust kernel  Rust         Ring 0: permissions, sandbox, secrets, approvals, budgets, ledger
Learning      Python       arena and judge (Ring 0), evolution, memory, voice
```

Only the kernel writes the database, the approvals and the secrets. Everything else asks it over a local socket. One set of schemas makes the
types of all three languages. [ARCHITECTURE.md](ARCHITECTURE.md) has the map and the way of one run through it.

## The road to 1.0

| Milestone | What it brings | Parts | Build gate |
| --- | --- | --- | --- |
| M0 · Foundations | contracts, replayed models, tasks, the arena | 6 of 6 | passed |
| M1 · Core | kernel, sandbox, tools, context, command line | 8 of 9 | open |
| M2 · Speed and cost | model profiles, router, teams, review, experiments | 8 of 8 | passed |
| M3 · Memory and learning | notes, search, skills, lessons, distillation | 6 of 6 | open |
| M4 · Self-upgrade | watch, propose, judge, roll out, undo | 4 of 8 | open |
| M5 · Code that improves itself | plugins, new parts, its own code | 0 of 6 | open |
| M6 · Always on | jobs, gateways, voice, WhatsApp | 3 of 5 | open |
| M7 · Studio, phone, desktop | the whole work in the browser and beside you | 0 of 7 | open |
| M8 · Release 1.0 | installers, guides, final report | 0 of 6 | open |

Several of the open parts are written and wait for their reviews. [HANDOFF.md](docs/HANDOFF.md) says exactly which, and what comes next.

Every part has a page in [docs/trace](docs/trace) that links each demand of the plan to its code, its test and its result, and
`scripts/trace.py` checks these links. Most of the code was written and reviewed by language models (Claude) under the direction of one
person, and the commits say so.

## Documentation

| You want to | Read |
| --- | --- |
| Use it | [CLI](docs/guides/CLI.md) · [STUDIO](docs/guides/STUDIO.md) · [MEMORY](docs/guides/MEMORY.md) · [SKILLS](docs/guides/SKILLS.md) · [CRON](docs/guides/CRON.md) · [GATEWAYS](docs/guides/GATEWAYS.md) · [VOICE](docs/guides/VOICE.md) |
| Understand how it learns | [EVOLVE](docs/guides/EVOLVE.md) · [PROMOTION](docs/guides/PROMOTION.md) · [ARENA](docs/guides/ARENA.md) · [DISTILLATION](docs/guides/DISTILLATION.md) · [BENCHMARKS](docs/BENCHMARKS.md) |
| Work on it | [ARCHITECTURE](ARCHITECTURE.md) · [CONTRIBUTING](CONTRIBUTING.md) · [TESTKIT](docs/guides/TESTKIT.md) · [TASKS](docs/guides/TASKS.md) · [REAL-TESTS](docs/guides/REAL-TESTS.md) |
| Check it before you trust it | [RING0-REVIEW](docs/guides/RING0-REVIEW.md) · [SECURITY](SECURITY.md) · [evidence ledger](docs/EVIDENCE-LEDGER.md) |
| Know why it is as it is | [PLAN](docs/PLAN.md) · [DECISIONS](docs/DECISIONS.md) · [the commits](docs/COMMITS.md) · [CHANGELOG](CHANGELOG.md) |

## Closed for now

This repository is private until the MVP is reached and its owner opens it. Until then please pass nothing of it on. The
[MIT license](LICENSE) is the one it is meant to open under. Reused code keeps its own license and is listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Sisyphus is an independent personal project. It does not compete with any provider and is not affiliated with one. Names of other products
appear only as plain references.
