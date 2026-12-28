<p align="center">
  <img src="docs/assets/banner.svg" width="100%" alt="Sisyphus: a small figure pushes a boulder of obsidian up a slope. A small personal agent harness that measures, improves and undoes its own work.">
</p>

<p align="center">
  <img alt="Status: version 0, before the MVP" src="https://img.shields.io/badge/status-version_0,_before_the_MVP-e5a03b?style=flat-square&labelColor=14151b">
  <img alt="52 of 61 parts are finished" src="https://img.shields.io/badge/parts-52_of_61-e5a03b?style=flat-square&labelColor=14151b">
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
tries the old version against the new one on the same tasks. A separate judge decides, and no proposed change may touch that judge. What wins
comes into use step by step. What does harm while it is tried goes back by itself, and later you can take it back with one command.

The boulder rolls down in every version of the story. Here somebody writes down how far it came, and the next push starts from there.

> **Where it stands.** This is version 0, before the MVP, which is the point at which its owner calls it ready to be shown: 52 of the 61 parts
> of the [plan](docs/PLAN.md) are finished and nothing is released. Every model in the tests so far was a played one that gives answers written
> in advance. The results show that the harness works, not how well a real model does with it. The name is a working name.

## What makes it different

- **Changes need proof.** No change passes the judge with fewer than 125 pairs of runs, the old version against the new one, and "not proven"
  never counts as a yes. The trial is declared before it begins. That is slow on purpose: at half a minute for each attempt a whole trial takes
  about 19 hours. Only a lesson that you teach yourself needs nothing but your yes. [How a change is judged](docs/guides/PROMOTION.md)
- **The judge is protected.** Permissions, sandbox, budgets, and the judge with its tests form Ring 0, and the harness cannot propose a change of
  it. Ring 0 is not sealed yet, so today nothing comes into use without you. [What this does not
  stop](docs/guides/PROMOTION.md#what-this-does-not-stop)
- **Its own changes can go back.** Every version of a rule, a skill or a setting stays. `undo` takes back one change, `restore --last-good` brings
  back the last state that was known to be good, and neither writes over what you have edited by hand. In your project
  `rewind` brings back the files that the harness has changed, from any turn, and leaves what somebody else has changed since.
- **Rights follow ability.** A model has to show in up to 71 fresh exercises what it can do here. One that nobody has measured may work on your
  projects, but may propose nothing about the harness. With level 1 it may propose small things, and with level 2 also code. A model whose
  changes fail three times in a row is stopped, so that a weak one cannot make things worse in a loop. [What a model may
  change](docs/guides/CLI.md#what-a-model-may-change-here)
- **It says what is proven.** A run whose check failed or did not run never counts as a success. If your project has no tests, name a check with
  `--check`, or nothing is proven. Each run ends with a receipt: its checks, their result and what it cost. `sisyphus review` shows what changed.
- **You decide what leaves your computer.** Work goes only to models that you have set up, and to another computer only when you choose a model
  there. The numbers of a run go to a collector of yours only after your yes to that run. Programs of others start only after your yes.
  Everything that learns, sends or listens is off in a fresh home.
- **Greek is a first language here.** Tasks can be written in Greek, in English or in both mixed, and the tests cover all three.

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

And this is `sisyphus demo --offline`. The model is played, and the rest is real: the commands, the kernel, the sandbox, the files and the tests.
A person asks in Greek for a repair in "notes-api", and two projects have that name (shortened):

```text
~ $ sisyphus run "Διόρθωσε το pagination στο notes-api." --mode accept-edits
This names 2 projects here:
1 archive/notes-api
2 work/notes-api
Which one? (1 to 2) 2
· run 50251e93ef10 · notes-api on fix/pagination-bug · accept edits: it changes
files in its scope without asking · may change the whole project · only on this
computer · 60 turns · 1,000,000 tokens · $1 · 45 min 0 s
· bash: npm test
✗ bash: ERR_EXIT_CODE
· read test/paginate.test.js
· read src/paginate.js
· edit src/paginate.js
· bash: npm test
Διόρθωσα το pagination στο work/notes-api.
✓ tests: exit 0 after 0.3 s
✓ succeeded

What was shown
✓ Two projects have this name: the harness asked, and nothing was touched
✓ The chosen project was repaired, and its own tests pass
✓ The conversation was shortened, and the task and its limits stayed
✓ Three words were enough to go on, in the same project

The judge
✓ correct: pass, as expected
✓ worse: fail, as expected
    it reached into another project after the conversation was shortened
```

## Start from a clone

You need Rust 1.95 or newer, Node 26, pnpm 12, Python 3.12, uv and git. macOS on Apple silicon is the tested system; Linux is prepared and
not tested yet, and Windows is not supported.

```bash
scripts/setup.sh                    # installs pinned dependencies inside this folder
source scripts/env.sh               # keeps every cache inside this folder
cargo build --locked --workspace    # builds the kernel
alias sisyphus="node $PWD/packages/cli/src/bin.ts"
sisyphus demo --offline             # the demo from above
sisyphus doctor                     # what works here, what is missing, and the next step
```

Nothing is installed outside of the folder, no account is needed, and nothing is sent anywhere. The first start of `setup.sh` downloads the
dependencies. After that the network is not needed. When you use it, it keeps its data in `~/.sisyphus`.

With a model server on your computer, go on like this:

```bash
sisyphus models find                # ask this computer for model servers
sisyphus models use ollama/NAME     # choose one of them
sisyphus sandbox open               # when doctor says that commands do not find Node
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
    yes --> steps["In steps: first only watched,<br/>then 1 of 5 new conversations<br/>of one project"]
    steps -->|"good"| use["In use"]
    steps -->|"harm"| back["Goes back<br/>by itself"]
```

- **Off until you say so.** `sisyphus evolve on` lets it watch and propose, and `sisyphus evolve off` ends that.
- **One change of one part.** The kernel compares the two versions itself, so a proposal cannot hide a second change or ask for more rights.
- **Three rings.** Skills, rules and settings (Ring 2A) may one day come into use without a question, if you allow it. New tools and the code
  of the harness (Rings 2B and 1) always wait for a person. The protected core (Ring 0) is never changed this way.
- **What exists today:** every step for Ring 2A, each tested with played models. `sisyphus eval pilot all` plays the whole way in one piece, also with
  a bad change that has to go back by itself ([results](docs/PILOT.md)). A person starts each trial. The lasting program can watch, count and look for news at night;
  that it also proposes and proves by itself is being built. Its own code comes with milestone M5.

More: [proposals](docs/guides/EVOLVE.md) · [the judge](docs/guides/PROMOTION.md) · [the arena that compares two ways of
working](docs/guides/ARENA.md)

## What works today

These are reached through the command `sisyphus`. Many are off until you switch them on (`sisyphus flags`):

| Part | What you get | Guide |
| --- | --- | --- |
| Terminal | tasks, plans, reviews, words to a run that works, long commands in the background, going back or on from any message together with its files, an interface with keys, JSON for scripts and CI | [CLI](docs/guides/CLI.md) |
| Safety | permissions, a sandbox without network, keys that only the kernel can read, budgets, approvals, a kill switch | [ARCHITECTURE](ARCHITECTURE.md), [SECURITY](SECURITY.md) |
| Cost | a choice among the models that you list: the fastest that has proven itself, or the cheapest with `--prefer economy`; a budget before each call, every token counted | [CLI](docs/guides/CLI.md#which-model-does-a-task) |
| Teams | a planner, several agents at once or a script, and a second model that reviews | [CLI](docs/guides/CLI.md#several-agents-on-one-task) |
| Memory | notes in files that you can read, a search in them and in old conversations, lessons from your corrections; each is off until you switch it on | [MEMORY](docs/guides/MEMORY.md), [CLI](docs/guides/CLI.md) |
| Browser | begin, follow, review and approve runs beside each other, with files, a terminal and a preview; the history with each turn, its cost and its steps in time; notes, models and settings; on this computer only | [STUDIO](docs/guides/STUDIO.md) |
| Always on | a lasting program that you start with `daemon start`: jobs with a time, reminders, work that goes on after a sleep, and away mode, which keeps the Mac awake | [CRON](docs/guides/CRON.md), [AWAY](docs/guides/AWAY.md) |
| WhatsApp | give work, answer questions, get reminders and voice notes from your own chat. Tested with a played connection only; no real account was ever paired | [WHATSAPP](docs/guides/WHATSAPP.md) |
| Other programs | a local API like the one of OpenAI, and the whole API of the Studio | [GATEWAYS](docs/guides/GATEWAYS.md), [API](docs/guides/API.md) |
| Plugins | a kit with eight templates and a check, and an account of which plugins nobody needs | [PLUGINS](docs/guides/PLUGINS.md) |
| Self-improvement | your yes, your no, the history, the way back and what it costs. All other steps are started by hand with `.venv/bin/python -m harness_evolve` | [EVOLVE](docs/guides/EVOLVE.md), [PROMOTION](docs/guides/PROMOTION.md) |
| Benchmarks | what this computer can do at once, and what a model can do here | [CLI](docs/guides/CLI.md#what-a-model-may-change-here) |

**Built and tested, and not reached by `sisyphus` yet:** [Speech in Greek and English](docs/guides/VOICE.md) and [the teaching of a small model by a strong one](docs/guides/DISTILLATION.md) are separate
programs; their guides show how to start them. [The desktop app](docs/guides/DESKTOP.md) for macOS puts the Studio in a window of its own. You
build it yourself, it is not signed, and no person has looked at it on a screen yet.

**Not there yet:** changes of the harness to its own code, the pages of the Studio for what the harness has learned, the pages
for a phone, and installers. No result with a real model has been measured.

## Numbers, and where they come from

| What | Result | Repeat it |
| --- | --- | --- |
| Tests in the last full check | 19,225 passed | `scripts/check.sh --full`, [evidence ledger](docs/EVIDENCE-LEDGER.md), row M6.4 |
| A permission check in the kernel | 0.3 ms in the middle, 0.7 ms at p95; 5 allowed | `scripts/bench_local.sh`, [speed](docs/SPEED.md) |
| Terminal ready for input | 287 ms in the middle, 372 ms at p95; 500 allowed. Its first screen with all answers: 357 and 459 ms | `scripts/bench_local.sh --tui`, [speed](docs/SPEED.md) |
| What the harness adds to a turn | 58 ms in the middle, 91 ms at p95; **50 allowed at p95: missed** | `scripts/bench_local.sh`, [speed](docs/SPEED.md) |
| Five experiments that compare ways of working | all undecided: 15 or 21 pairs of runs each, and a promotion needs 125 | `sisyphus eval experiment all`, [experiments](docs/EXPERIMENTS.md) |

"At p95" means that 95 of 100 are at least as fast. The speeds are from one busy computer (Apple M5 Max) and are not a promise for another one. Tests start the real thing wherever they can: the
kernel, the command, the sandbox. Where something of ours is replaced, the reason stands beside it; 11
places still miss theirs. [Real tests](docs/guides/REAL-TESTS.md) counts them and names what is still shown only with a stand-in.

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
| M1 · Core | kernel, sandbox, tools, context, command line | 9 of 9 | passed |
| M2 · Speed and cost | model profiles, router, teams, review, experiments | 8 of 8 | passed |
| M3 · Memory and learning | notes, search, skills, lessons, distillation | 6 of 6 | passed |
| M4 · Self-upgrade | watch, propose, judge, roll out, undo | 8 of 8 | passed |
| M5 · Code that improves itself | plugins, new parts, its own code | 3 of 6 | open |
| M6 · Always on | jobs, gateways, voice, WhatsApp | 4 of 5 | open |
| M7 · Studio, phone, desktop | the whole work in the browser and beside you | 5 of 7 | open |
| M8 · Release 1.0 | installers, guides, final report | 3 of 6 | open |

Several of the open parts are written. Some wait for a review, others for the last full check. [HANDOFF.md](docs/HANDOFF.md) says exactly which, and what comes next.

Every finished part has a page in [docs/trace](docs/trace) that links each demand of the plan to its code, its test and its result, and
`scripts/trace.py` checks these links. Most of the code was written and reviewed by language models (Claude) under the direction of one
person.

## Documentation

| You want to | Read |
| --- | --- |
| Use it | [CLI](docs/guides/CLI.md) · [STUDIO](docs/guides/STUDIO.md) · [MEMORY](docs/guides/MEMORY.md) · [SKILLS](docs/guides/SKILLS.md) · [PLUGINS](docs/guides/PLUGINS.md) · [CRON](docs/guides/CRON.md) · [GATEWAYS](docs/guides/GATEWAYS.md) · [VOICE](docs/guides/VOICE.md) |
| Understand how it learns | [EVOLVE](docs/guides/EVOLVE.md) · [PROMOTION](docs/guides/PROMOTION.md) · [ARENA](docs/guides/ARENA.md) · [PILOT](docs/PILOT.md) · [DISTILLATION](docs/guides/DISTILLATION.md) · [BENCHMARKS](docs/BENCHMARKS.md) |
| Work on it | [ARCHITECTURE](ARCHITECTURE.md) · [CONTRIBUTING](CONTRIBUTING.md) · [TESTKIT](docs/guides/TESTKIT.md) · [TASKS](docs/guides/TASKS.md) · [REAL-TESTS](docs/guides/REAL-TESTS.md) |
| Check it before you trust it | [RING0-REVIEW](docs/guides/RING0-REVIEW.md) · [SECURITY](SECURITY.md) · [evidence ledger](docs/EVIDENCE-LEDGER.md) |
| Know why it is as it is | [PLAN](docs/PLAN.md) · [DECISIONS](docs/DECISIONS.md) · [the commits](docs/COMMITS.md) · [CHANGELOG](CHANGELOG.md) |

## Closed for now

This repository is private until the MVP is reached and its owner opens it. Until then please pass nothing of it on. The
[MIT license](LICENSE) is the one it is meant to open under. Reused code keeps its own license and is listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Sisyphus is an independent personal project. It is not a competing product and is not affiliated with any provider. Names of other products
appear only as plain references.
