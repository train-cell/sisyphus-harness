<p align="center">
  <img src="docs/assets/banner.svg" width="100%" alt="Sisyphus: a small figure pushes a boulder of obsidian up a slope. A small personal agent harness that measures, improves and undoes its own work.">
</p>

<p align="center">
  <img alt="Status: version 0, nothing is released" src="https://img.shields.io/badge/status-version_0,_not_released-e5a03b?style=flat-square&labelColor=14151b">
  <img alt="61 of 61 parts are finished" src="https://img.shields.io/badge/parts-61_of_61-e5a03b?style=flat-square&labelColor=14151b">
  <img alt="Rust, TypeScript and Python" src="https://img.shields.io/badge/written_in-Rust_·_TypeScript_·_Python-5c6170?style=flat-square&labelColor=14151b">
  <img alt="Tested on macOS with Apple silicon" src="https://img.shields.io/badge/tested_on-macOS_·_Apple_silicon-5c6170?style=flat-square&labelColor=14151b">
</p>

<p align="center">
  <a href="#see-it-work">See it work</a> ·
  <a href="#start-from-a-clone">Start</a> ·
  <a href="#what-leaves-your-computer">What leaves your computer</a> ·
  <a href="#how-it-improves-itself">How it improves itself</a> ·
  <a href="#what-works-today">What works today</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="README.el.md">Ελληνικά</a>
</p>

# Sisyphus

**Sisyphus works on your code with a language model that you choose, asks before it changes something, and shows what it did.** A program like this
is called an agent harness: it gives the model tools, memory, limits and a task. This one also notices what fails again and again in your
own work, proposes one small change to itself, and tries the old version against the new one. A separate judge decides, and no proposed change may
touch that judge. It is for one person at one computer who works in a terminal, writes Greek or English, and wants proof and not promises.

The boulder rolls down in every version of the story. Here somebody writes down how far it came, and the next push starts from there.

> **Where it stands.** This is version 0. Nothing is released, and the name is a working name.
>
> - **Proven with tests:** the harness itself. 61 of the 61 parts of the [plan](docs/PLAN.md) are finished, each with [a page of its proofs](docs/trace).
> - **Not proven yet:** that it is useful, which means more correct work for each hour and each euro. Only work with a real model can show that.
>   Every model in the tests was a played one, with answers written in advance, and no provider on the internet was ever asked. One model on one
>   computer has done a few small tasks by hand ([what it said](docs/guides/PROVIDERS.md#a-server-on-this-computer-that-wants-a-key)). That is no measurement.
> - **Tested on** macOS with Apple silicon only. Nobody has tried it on Linux, and it does not work on Windows yet.
> - **Try it in one command, without a model or an account:** `sisyphus demo --offline`, after [the installation](#start-from-a-clone).

## What makes it different

- **Changes need proof.** No change passes the judge with fewer than 125 pairs of runs, the old version against the new one, and "not proven"
  never counts as a yes. The trial is declared before it begins. That is slow on purpose: at half a minute for each attempt a whole trial takes
  about 19 hours. Only a lesson that you teach yourself needs nothing but your yes. [How a change is judged](docs/guides/PROMOTION.md)
- **The judge is protected.** Permissions, sandbox, budgets, and the judge with its tests form the protected core, called Ring 0. The harness
  cannot propose a change of it. The core is not sealed yet, so today nothing comes into use without you. [What this does not
  stop](docs/guides/PROMOTION.md#what-this-does-not-stop)
- **What it does can go back.** `rewind` brings back the files that a task has changed. `undo` takes back a change that the harness made in itself, and
  `restore --last-good` goes back to the last state that was known to be good. None of them writes over what you have edited by hand.
- **Rights follow ability.** A model has to show in up to 71 fresh exercises what it can do here. One that nobody has measured may work on your
  projects, but may propose nothing about the harness. With level 1 it may propose small things, and at the highest level also code. A model whose
  changes fail three times in a row is stopped. [What a model may do](docs/guides/ABILITY.md)
- **It says what is proven.** A run whose check failed or did not run never counts as a success. If your project has no tests, name a check with
  `--check`, or nothing is proven. Each run ends with a receipt: its checks, their result and what it cost. `sisyphus review` shows what changed.
- **You decide what leaves your computer.** Work goes only to models that you have set up, and to another computer only when you choose a model
  there. The numbers of a run go to a collector of yours only after your yes to that run. Programs of others start only after your yes.
  Everything that learns, sends or listens is off in a fresh home.
- **Greek is a first language here.** Tasks can be written in Greek, in English or in both mixed, and the tests cover all three. Most
  messages of the program are still in English.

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

After [the installation](#start-from-a-clone), the demo plays a whole task. It needs no model, no account and no network. **It is a recording:** the answers of the model were written in advance, and the first line
says so. The rest is real: the commands, the kernel, the sandbox, the files and the tests.

<!-- check: run timeout=600 -->
```bash
sisyphus demo --offline
```

A person asks in Greek for a repair in "notes-api", and two projects have that name. Some of its lines:

<!-- check: shows -->
```text
REPLAY, not a real model: recorded answers stand in the place of a model. …
~ $ sisyphus run "Διόρθωσε το pagination στο notes-api." --mode accept-edits
This names 2 projects here:
1 archive/notes-api
2 work/notes-api
Which one? (1 to 2) 2
· run … · notes-api on fix/pagination-bug · accept edits: it changes
files in its scope without asking · may change the whole project · only on this
computer · 60 turns · 1,000,000 tokens · $1 · 45 min 0 s
· bash: npm test
✗ bash: ERR_EXIT_CODE
· read test/paginate.test.js
· read src/paginate.js
· edit src/paginate.js
· bash: npm test
Διόρθωσα το pagination στο work/notes-api.
✓ tests: exit 0 after … s
✓ succeeded

What was shown
✓ Two projects have this name: the harness asked, and nothing was touched
✓ The chosen project was repaired, and its own tests pass
✓ The conversation was shortened, and the task and its limits stayed
✓ Three words were enough to go on, in the same project

Network  nothing tried to leave this computer

The judge
✓ correct: pass, as expected
✓ worse: fail, as expected
    it reached into another project after the conversation was shortened

✓ The demo passed
```

## Start from a clone

No release is published yet, so you build the program from its source. You need Rust 1.95 or newer, Node 26, pnpm 12, Python 3.12, uv and git. Fetch this repository with `git clone`
and the address where you read this, and go into its folder with `cd`. These lines belong there:

<!-- check: reason the first command downloads the pinned packages, and the build takes minutes; docs/guides/check/fresh_clone.py does all of it in a new clone -->
```bash
scripts/setup.sh                    # installs the packages inside this folder. Only this needs the network
(source scripts/env.sh && cargo build --locked --release --workspace)      # builds the kernel
(source scripts/env.sh && pnpm --filter @harness/web build)               # builds the page that `sisyphus web` opens
alias sisyphus="node $PWD/packages/cli/src/bin.ts"
```

Keep `--release` and the brackets: without them you get a kernel for tests, which forgets every key when it ends. Nothing is installed outside of
the folder. Then see whether it works:

<!-- check: run timeout=600 -->
```bash
sisyphus doctor                     # what works here, what is missing, and the next step
sisyphus demo --offline             # the demo from above
```

<!-- check: shows -->
```text
✓ Kernel            harness-kernel 0.1.0, starts with the first run
✓ The demo passed
```

A task of your own needs a model. With a model server on your computer, for example Ollama, go into the folder of your own project with `cd`,
in the same terminal, and go on like this:

<!-- check: help each of these needs a model server or a person who answers -->
```bash
sisyphus models find                # ask this computer for model servers
sisyphus models use ollama/NAME     # choose one of them
sisyphus sandbox open               # when doctor says that commands do not find Node
sisyphus run --mode plan "Explain what this project does"
sisyphus run "Fix the failing test in src/dates"
sisyphus rewind last                # bring back the files that the last task has changed
sisyphus web                        # follow and review the run in the browser
```

In the mode `ask`, which you get when you name none, it asks before every change. The first steps, slowly: [USE](docs/guides/USE.md), and in Greek
[GREEK](docs/guides/GREEK.md). All commands: [the command line](docs/guides/CLI.md).

## What leaves your computer

**Nothing, until you allow it.** Work stays on this computer until you set up a model somewhere else and choose it. Then what that model reads goes to its
provider, and a run says so before it begins. The commands of a run have no network on this computer. Other things go out
only when you have switched them on, and ask you as well: [a browser](docs/guides/BROWSER.md) and [web pages as text](docs/guides/WEB.md) about every host,
[commands on another computer](docs/guides/BACKENDS.md) about every one, and [servers of tools](docs/guides/MCP.md) at an address before their first use. What you
write in [WhatsApp](docs/guides/WHATSAPP.md) goes through WhatsApp, with a program that somebody else has made.

- **There is no telemetry.** The program sends no numbers about its use and no report of a mistake, and it looks for no update.
  `sisyphus doctor --bundle FILE` writes a file for somebody who helps you. It shows first what is in it, and it sends the file nowhere.
- **Off in a new home:** a model on the internet in place of one that does not answer here, messages from outside, work while you are away, changes that come into use without
  your yes, the local door for other programs, the look at public lists of releases, and everything that learns. Sending something to a public
  list of plugins does not exist.
- **Your keys** go to the kernel, which keeps them in the keychain of the system and gives them back to nobody. A subscription, such as one for ChatGPT or
  Claude, is not used as a model here. It counts only through the program of its own provider: that one can be given a part of a task after `sisyphus external on NAME`, but today the
  real one does not get far, because the sandbox gives it [no network and no sign-in](docs/guides/CLI.md#a-part-for-a-program-of-somebody-else).
- **Your data** is in `~/.sisyphus` on your computer, and nothing of it is in this folder.

Each connection that the program can make, what it sends and how to close it: [NETWORK](docs/NETWORK.md).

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

- **Off until you say so.** `sisyphus evolve on` lets it watch and propose, and `sisyphus evolve off` ends that. Nothing of it starts by itself until
  you start [the lasting program](docs/guides/AWAY.md) with `sisyphus daemon start`. That one watches at night, and takes a change that you have accepted from
  step to step. At night it also tries one change by itself when a weakness has shown up and a model was measured for it.
- **One change of one part.** The kernel compares the two versions itself, so a proposal cannot hide a second change or ask for more rights.
- **Three rings.** Skills, rules and settings (Ring 2A) may one day come into use without a question, if you allow it. New tools and the code
  of the harness (Rings 2B and 1) always wait for a person. The protected core (Ring 0) is never changed this way.
- **What exists today:** every step for Ring 2A, each tested with played models. `sisyphus eval pilot all` plays the whole way in one piece, also with
  a bad change that has to go back by itself ([results](docs/PILOT.md)). `sisyphus grow` lets a strong model write a new tool, which then waits for its
  trial and your yes. The harness can also write a repair of its own code: `.venv/bin/python -m harness_evolve core`, from a checkout, makes a folder with a
  patch. Nothing of it is used until you merge it ([CORE-CHANGES](docs/guides/CORE-CHANGES.md)).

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
| Browser (the Studio) | begin, follow, review and approve runs beside each other, with files, a terminal and a preview; the history with each turn, its cost and its steps in time; notes, models and settings. Only this computer reaches it | [STUDIO](docs/guides/STUDIO.md) |
| While you are away | jobs at a time that you say or after an event, the nightly work, and away mode, which keeps the computer awake. They work while the lasting program runs, and only you start that | [CRON](docs/guides/CRON.md), [AWAY](docs/guides/AWAY.md) |
| WhatsApp | tasks, answers and your yes or no in your own chat. Tested with a played one: no real account was ever connected | [WHATSAPP](docs/guides/WHATSAPP.md) |
| Phone | a page for the phone on the home network, paired with four words: it reads, answers when you allow it, sends messages and speaks. Tested in Chromium, not on a real phone | [MOBILE](docs/guides/MOBILE.md) |
| Install | the files of a release: install, upgrade with a way back, uninstall, and your data stays. No release is published yet, and nothing is signed | [INSTALL](docs/guides/INSTALL.md) |
| What it learned | in the Studio, `/learn` shows what it changed, what waits for your yes and what was refused. In the terminal: `sisyphus history --changes` | [STUDIO](docs/guides/STUDIO.md) |
| Other places to work | commands in a container or on another computer, a browser for a run, work inside an editor. No real Docker and no real editor was part of a test | [BACKENDS](docs/guides/BACKENDS.md), [BROWSER](docs/guides/BROWSER.md), [ACP](docs/guides/ACP.md) |
| Tools of others | the tools, resources and prompts of MCP servers, each asked about before it starts and before it does something | [MCP](docs/guides/MCP.md) |
| Other programs | a local API like the one of OpenAI, signed webhooks that start jobs of yours, and the whole API of the Studio | [GATEWAYS](docs/guides/GATEWAYS.md), [API](docs/guides/API.md) |
| Plugins | a kit with eight templates and a check, and an account of which plugins nobody needs | [PLUGINS](docs/guides/PLUGINS.md) |
| Self-improvement | your yes, your no, the history, the way back, what it costs, and a new tool with `grow`. The night begins proposals and trials when you have switched them on, and `.venv/bin/python -m harness_evolve` begins a single one by hand | [EVOLVE](docs/guides/EVOLVE.md), [PROMOTION](docs/guides/PROMOTION.md) |
| Benchmarks | what this computer can do at once, and what a model can do here | [CLI](docs/guides/CLI.md#what-a-model-may-change-here) |

**Speech in Greek and English** ([VOICE](docs/guides/VOICE.md)) is off until you switch it on. Then the terminal hears you with Ctrl-T and reads answers aloud with `/speak`, a task can read a sound file,
and the WhatsApp channel, the phone page and the Studio use it too.
**Built and tested, and not a part of the command `sisyphus`:** [the teaching of a small model by a strong one](docs/guides/DISTILLATION.md). Its guide shows how to start it, and what it has found waits in `sisyphus learn` for your yes.
[The desktop app](docs/guides/DESKTOP.md) for macOS puts the Studio in a window of its own. You build it yourself, it is not signed, and no person has
looked at it on a screen yet.

<!-- What stands here is compared with the program by docs/guides/check/tests/test_today.py. -->
**Not there yet:** a public list of plugins, a seal of the protected core, and a comparison that brings a skill from [`learn show`](docs/guides/CLI.md#show-it-once) into use. Its recording of the screen has not been tried on a real one. [The rules for Windows](docs/guides/WINDOWS.md) are written, and nothing of them has run there.

## Numbers, and where they come from

| What | Result | Repeat it |
| --- | --- | --- |
| Tests in one full check | 27,624 passed | `scripts/check.sh --full` at `e7b6ce0643a9`, [evidence ledger](docs/EVIDENCE-LEDGER.md), row gate-M8 |
| A permission check in the kernel | 0.3 ms in the middle, 0.7 ms at p95; 5 allowed | `scripts/bench_local.sh`, [speed](docs/SPEED.md) |
| Terminal ready for input | 287 ms in the middle, 372 ms at p95; 500 allowed. Its first screen with all answers: 357 and 459 ms | `scripts/bench_local.sh --tui`, [speed](docs/SPEED.md) |
| What the harness adds to a turn | 58 ms in the middle, 91 ms at p95; **50 allowed at p95: missed** | `scripts/bench_local.sh`, [speed](docs/SPEED.md) |
| Five experiments that compare ways of working | all undecided: 15 or 21 pairs of runs each, and a promotion needs 125 | `sisyphus eval experiment all`, [experiments](docs/EXPERIMENTS.md) |

"At p95" means that 95 of 100 are at least as fast. The speeds are from one busy computer (Apple M5 Max) and are not a promise for another one. Tests start the real thing wherever they can: the
kernel, the command, the sandbox. Where something of ours is replaced, the reason stands beside it; 13
places still miss theirs. [Real tests](docs/guides/REAL-TESTS.md) counts them and names what is still shown only with a stand-in.

## How it is built

```text
Surfaces      terminal · scripts and CI · browser · desktop app · editor · WhatsApp · local API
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
| M5 · Code that improves itself | plugins, new parts, its own code | 6 of 6 | passed |
| M6 · Always on | jobs, gateways, voice, WhatsApp | 5 of 5 | passed |
| M7 · Studio, phone, desktop | the whole work in the browser and beside you | 7 of 7 | passed |
| M8 · Release 1.0 | installers, guides, final report | 6 of 6 | passed |

This is the state at the commit that stands beside the tests above. All nine build gates have passed. What only a person can show, such as a
real model, a real phone and a signature, is still open. A few small points, and eleven promises of the plan that are not kept yet or only in part, stand in [FINAL-AUDIT](docs/FINAL-AUDIT.md). [HANDOFF](docs/HANDOFF.md) has the list.

Every finished part has a page in [docs/trace](docs/trace) that links each demand of the plan to its code, its test and its result, and
`scripts/trace.py` checks these links. Most of the code was written and reviewed by language models (Claude) under the direction of one
person.

## Documentation

| You want to | Read |
| --- | --- |
| Begin | [USE](docs/guides/USE.md), step by step · [GREEK](docs/guides/GREEK.md), the same in plain Greek · [PROVIDERS](docs/guides/PROVIDERS.md), a model here or on the internet · [INSTALL](docs/guides/INSTALL.md), install, upgrade, go back and uninstall |
| Use it | [CLI](docs/guides/CLI.md) · [CI](docs/guides/CI.md), a second look at each pull request · [STUDIO](docs/guides/STUDIO.md), the page · [MOBILE](docs/guides/MOBILE.md), the phone page · [MEMORY](docs/guides/MEMORY.md) · [SKILLS](docs/guides/SKILLS.md) · [PLUGINS](docs/guides/PLUGINS.md) · [HUB](docs/guides/HUB.md), plugins of others and yours for them · [CRON](docs/guides/CRON.md) · [GATEWAYS](docs/guides/GATEWAYS.md) · [PROGRAMS](docs/guides/PROGRAMS.md), a program of yours that uses it · [VOICE](docs/guides/VOICE.md) · [WEB](docs/guides/WEB.md), web pages as text · [MCP](docs/guides/MCP.md), servers of tools |
| Let it work elsewhere, or without you | [AWAY](docs/guides/AWAY.md) · [WHATSAPP](docs/guides/WHATSAPP.md) · [BACKENDS](docs/guides/BACKENDS.md), a container or another computer · [BROWSER](docs/guides/BROWSER.md) · [ACP](docs/guides/ACP.md), your editor · [DESKTOP](docs/guides/DESKTOP.md) |
| Know what it may do | [NETWORK](docs/NETWORK.md) · [SECURITY](SECURITY.md) · [ABILITY](docs/guides/ABILITY.md), what a model may change here |
| Understand how it learns | [EVOLVE](docs/guides/EVOLVE.md) · [PROMOTION](docs/guides/PROMOTION.md) · [ARENA](docs/guides/ARENA.md) · [PILOT](docs/PILOT.md) · [DISTILLATION](docs/guides/DISTILLATION.md) · [BENCHMARKS](docs/BENCHMARKS.md) |
| Work on it | [CONTRIBUTE](docs/guides/CONTRIBUTE.md) · [CORE-CHANGES](docs/guides/CORE-CHANGES.md), a change of its own code · [OVERLAY](docs/guides/OVERLAY.md), your own version beside new releases · [ARCHITECTURE](ARCHITECTURE.md) · [CONTRIBUTING](CONTRIBUTING.md), the rules · [TRIAL](docs/guides/TRIAL.md), a trial with a person · [GOVERNANCE](GOVERNANCE.md), who decides · [CODE OF CONDUCT](CODE_OF_CONDUCT.md) · [PAGE](docs/guides/PAGE.md) · [API](docs/guides/API.md) · [TESTKIT](docs/guides/TESTKIT.md) · [TASKS](docs/guides/TASKS.md) · [WINDOWS](docs/guides/WINDOWS.md) · [REAL-TESTS](docs/guides/REAL-TESTS.md) |
| Check it before you trust it | [COMPARISON](docs/COMPARISON.md), beside other agents and what they do better · [RING0-REVIEW](docs/guides/RING0-REVIEW.md) · [evidence ledger](docs/EVIDENCE-LEDGER.md) · [experiments](docs/EXPERIMENTS.md) · [traces](docs/guides/TRACES.md) |
| Know why it is as it is | [PLAN](docs/PLAN.md) · [DECISIONS](docs/DECISIONS.md) · [the commits](docs/COMMITS.md) · [CHANGELOG](CHANGELOG.md) |

## License, and closed for now

This repository is private until its owner opens it. Until then please pass nothing of it on. It is meant to open under the
[MIT license](LICENSE), with the line "The project contributors" as its copyright. Reused code keeps its own license and is listed in
[THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES.md).

Sisyphus is an independent personal project. It is not a competing product and is not affiliated with any provider. Names of other products
appear only as plain references.
