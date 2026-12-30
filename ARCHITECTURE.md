# Architecture

A map for the first day with this code. It describes what is there now; [what is only planned](#planned-not-there-yet) stands apart. The
whole plan is [docs/PLAN.md](docs/PLAN.md), its state [docs/HANDOFF.md](docs/HANDOFF.md), the reasons [docs/DECISIONS.md](docs/DECISIONS.md).

## Three layers

| Layer | Language | What it does | What it may not do |
|---|---|---|---|
| **Kernel** | Rust, [crates/](crates) | Keeps all durable state, checks every permission, starts commands in the sandbox, holds the keys, counts the budgets, decides about changes of the harness | It never asks a model what to do |
| **Runtime and surfaces** | TypeScript, [packages/](packages) and [apps/web](apps/web) | The loop of a run: prompt, model, tools, checks. Also the terminal, the page and the local API | It keeps no record of its own and gives no permission. It asks the kernel |
| **Judge and learning** | Python, [python/](python) | Tries versions against each other, decides with fixed rules, finds weaknesses, writes proposals, keeps the memory | It brings nothing into use. It proposes, and the kernel takes the step |

The types that all three share are written once, as JSON Schema in [schemas/](schemas). `scripts/codegen.py` makes the types for Rust,
TypeScript and Python from them.

## Which process runs what

```mermaid
flowchart LR
  person(["Person"])
  subgraph cli["sisyphus (Node)"]
    surface["Terminal, web page server, local API"]
    loop["Loop of a run"]
  end
  kernel["harness-kernel, one per home"]
  data[("Ledger and store")]
  box["Sandbox: commands, hooks, code search"]
  judge["Gate and examiner (Python)"]
  provider["Model provider"]
  engine["harness_evolve (Python)"]
  person --> surface
  surface --> loop
  loop -->|"JSON-RPC over a Unix socket"| kernel
  engine -->|"JSON-RPC over the same socket"| kernel
  kernel --> data
  kernel -->|"starts"| box
  kernel -->|"starts"| judge
  kernel -->|"adds the key and sends"| provider
```

- **`sisyphus`** is one Node process for each command ([packages/cli](packages/cli)). Node runs the TypeScript files directly. `run` holds
  the loop of the run in the same process. `run --detach`, the page and the local API give the run to a process of its own.
- **`harness-kernel`** ([crates/harness-kernel](crates/harness-kernel)) is one process for each home. The first command starts it
  ([ensure.ts](packages/protocol/src/client/ensure.ts)), and it ends after 30 minutes without work. It alone opens the database.
- **What the kernel starts:** the commands and hooks of a run, the code search and the language servers, in the sandbox of the system
  (`sandbox-exec` on macOS, `bwrap` on Linux); a process that counts tokens; and the Python of the gate and of the examiner. When the person has
  stored a place for it, also a container of Docker or `ssh` to another computer ([BACKENDS.md](docs/guides/BACKENDS.md)).
- **What the runtime starts:** MCP servers that are programs. They run **outside** the sandbox, with the rights of the person, so a person
  at the terminal has to say yes to each one. With the flag `browser.enabled` also a Chromium, behind a proxy of its own
  ([BROWSER.md](docs/guides/BROWSER.md)).
- **The lasting program** (`sisyphus daemon start`, [daemon/](packages/cli/src/daemon)) is one process for each home that only a person starts. It begins
  the jobs of the calendar, each with a worker process of its own, keeps the message channel open, and does the nightly work: it starts the steps
  of `harness_evolve` whose switches are on ([AWAY.md](docs/guides/AWAY.md)).
- **What a person starts by hand:** `python -m harness_evolve` and the arena. A plain coding run starts no Python. With the flag
  `skills.fitting`, or with one of the memory tools on, it asks the memory program.

**How they talk.** Every client sends JSON-RPC 2.0, one message in a line, over the socket `run/kernel.sock` in the home. The methods and
who may call each one stand in [table.rs](crates/harness-kernel/src/table.rs). A caller is the owner, the system, the worker of one run or a
paired device, and shows a token for it. A worker can touch only its own run. [docs/decisions/0002-kernel.md](docs/decisions/0002-kernel.md)
has the details.

**How a model is asked.** The request goes through the kernel, which adds the key and holds the limits. The one exception is a model server
on this computer that needs no key: the runtime asks it directly ([provider.ts](packages/cli/src/work/provider.ts)).

## The way of one run, from the request to the evidence

1. **Request.** [commands/run.ts](packages/cli/src/commands/run.ts) reads the options. The model is the one that the person names, or
   [packages/router](packages/router) chooses one of the models that the person has set up.
2. **Contract.** [work/contract.ts](packages/cli/src/work/contract.ts) writes down goal, project, mode, allowed tools, limits and checks.
   The kernel takes this contract, holds the run to its limits and gives a token for this one run
   ([work/begin.ts](packages/cli/src/work/begin.ts)).
3. **Parts.** [work/assemble.ts](packages/cli/src/work/assemble.ts) puts the run together: what the model reads
   ([packages/context](packages/context)), instructions and skills of the project ([packages/importers](packages/importers)), tools
   ([packages/tools](packages/tools)), hooks ([packages/hooks](packages/hooks)), MCP servers ([packages/mcp](packages/mcp)), and the learned
   parts that are in use.
4. **Loop.** [run-task.ts](packages/runtime/src/loop/run-task.ts) asks the model and checks each answer strictly
   ([checks/answer.ts](packages/runtime/src/checks/answer.ts)). The inner loop comes from [vendor/pi-agent](vendor/pi-agent).
5. **Tool calls.** [pipeline.ts](packages/tools/src/run/pipeline.ts) takes each call through the same gates: schema, hooks, the permission
   check of the kernel, a question to the person when the rules ask for one, then the work. Commands run in the sandbox. What a call will do
   is recorded before it is done, and its result after it.
6. **Checks.** When the model says that it is done, [verify.ts](packages/runtime/src/loop/verify.ts) runs the checks of the contract
   (`--check`, `--until`). A failed check sends the model back to work, within the limits.
7. **Receipt.** [receipt.ts](packages/runtime/src/loop/receipt.ts) writes what was done, changed, checked and used. The kernel ends the run
   with it. Long outputs lie in the store and are named by their digest (`evidence://…`).
8. **Reading back.** `watch`, `inspect`, `explain`, `review` and the page read the same record.

With `--plan-first`, `--part`, `--split` or `--script` several agents share one task: [team/lead.ts](packages/cli/src/team/lead.ts) with
[packages/orchestrator](packages/orchestrator). Each part is a run of its own with the same gates.

## Where the data lies

The home is `~/.sisyphus`, or `$APP_HOME`. Its folders are open to their owner only (0700), and nothing of it is in the repository. The
schema of the ledger is in [crates/harness-ledger/schema](crates/harness-ledger/schema).

| Folder | What is in it | Made by |
|---|---|---|
| `state/` | `ledger.sqlite`: sessions, runs, events, approvals, budgets, jobs, changes | kernel |
| `store/` | `blobs/` (contents by digest) and `artifacts/` (every version of every learned part, and which one is live) | kernel |
| `run/` | socket, lock, tokens of the owner and of the system | kernel |
| `logs/`, `secrets/` | logs of the kernel and of runs in the background; an encrypted file for keys where the system has no keychain | kernel, `sisyphus` |
| `config/` | models, limits, rules and switches. [CLI.md](docs/guides/CLI.md) lists the files | person, `sisyphus` |
| `memory/` | notes as Markdown files. [MEMORY.md](docs/guides/MEMORY.md) | person, memory program |
| `candidates/`, `evals/` | drafts of changes; trials and their results | learning, arena |
| `instructions/`, `skills/`, `rules/`, `hooks/`, `commands/`, `profiles/` | what the person adds | person |

## The rings: who may change what

| Ring | What belongs to it | Who may change it |
|---|---|---|
| **0** | The kernel, the ledger, the store, trust, guards, the contracts, the judge and its tests, the frozen tasks, the policies, the scripts. The list is [policy/ring0.toml](policy/ring0.toml) | A person only. The harness cannot propose a change of it |
| **1** | The rest of the code: runtime, surfaces, edits, code search, learning | A person merges |
| **2B** | Tools, hooks and other parts that run something | The owner says yes to each one |
| **2A** | Text and settings: rules, skills, profiles of models | The owner says yes, or it goes in by itself when Ring 0 is sealed **and** the owner has switched on `evolve auto` |

`scripts/seal_ring0.sh` seals Ring 0: it writes the digest of every file of the list. **It is not sealed yet** (`policy/RING0.sha256` does
not exist), so today nothing goes into use without a person.

## The way of a change that the harness proposes

```mermaid
flowchart LR
  gap["Gap seen in real runs"] --> draft["Candidate"]
  draft --> trials["Trials in the arena"]
  trials --> gate{"Gate"}
  gate -->|"reject or no answer"| kept["Kept, not used"]
  gate -->|"accept"| yes["Yes of the owner"]
  yes --> shadow["Shadow"]
  shadow --> canary["Canary"]
  canary --> live["Promoted"]
  shadow -->|"harm"| back["Old version"]
  canary -->|"harm"| back
  live -->|"undo or drift"| back
```

| Step | What happens | Where |
|---|---|---|
| Gap | Ended runs are read. The same failure in two independent runs opens a case with a cause | [harness_evolve/observe](python/harness_evolve/observe) |
| Candidate | Fixed rules write one small change, a measured model only when they have none. The kernel reads out of the files how large it is and what it asks for | [propose](python/harness_evolve/propose), [proposed.rs](crates/harness-kernel/src/proposed.rs) |
| Trials | Old and new version do the same tasks in fresh folders. The plan of the trial is declared first | [prove](python/harness_evolve/prove), [harness_eval/arena](python/harness_eval/arena), [graders](python/harness_eval/graders) |
| Gate | A program of its own, started by the kernel, reads the results and says accept, reject or defer | [gate.rs](crates/harness-kernel/src/gate.rs), [harness_eval/gate](python/harness_eval/gate) |
| Stages | Shadow: the program works out what the new version would have chosen, and changes nothing. Canary: one new conversation in five of the project with the weakness works with it. Then it is live | [rollout](python/harness_evolve/rollout), [rollout.rs](crates/harness-kernel/src/rollout.rs) |
| Way back | The pointer goes back to the version before; every version stays. `sisyphus undo`, `sisyphus restore --last-good` | [swap.rs](crates/harness-store/src/artifacts/swap.rs) |

The numbers of the gate and of the stages are in [policy/promotion.json](policy/promotion.json); the levels that a model needs are in
[policy/ability.json](policy/ability.json). The engine is off until `sisyphus evolve on`. The lasting program looks for gaps and takes accepted changes to
their next stage at night, and at its end it proposes or tries one change. A person can begin both at any time ([EVOLVE.md](docs/guides/EVOLVE.md),
[PROMOTION.md](docs/guides/PROMOTION.md)). A change of the program's own code (Ring 1) is begun by a person alone, has a judge of its own, and ends as a folder with a patch
([CORE-CHANGES.md](docs/guides/CORE-CHANGES.md)).

## Folders

| Crate | What it is | Ring |
|---|---|---|
| [harness-protocol](crates/harness-protocol) | Generated contract types | 0 |
| [harness-ledger](crates/harness-ledger) | The SQLite database: migrations, and one typed function for each durable change | 0 |
| [harness-store](crates/harness-store) | Contents by digest, versions of parts, the switch between them | 0 |
| [harness-trust](crates/harness-trust) | Paths, permission rules, sandbox, secrets, redaction, approvals | 0 |
| [harness-guards](crates/harness-guards) | Kill switch, locks, limits, loop guard, check of the seal | 0 |
| [harness-kernel](crates/harness-kernel) | The kernel process: socket, methods, gate, rollout | 0 |
| [harness-edit](crates/harness-edit) | Edits of a text file, refused as a whole when one part does not fit | 1 |
| [harness-codeidx](crates/harness-codeidx) | Who calls what in a project, and which tests a change touches | 1 |
| [harness-tokenizer](crates/harness-tokenizer) | Token counts with their error, word forms, filters for long output | 1 |

| Package or folder | What it is |
|---|---|
| [cli](packages/cli) | The command `sisyphus` and its terminal interface |
| [runtime](packages/runtime) | The loop of a run, providers, checks, flags |
| [protocol](packages/protocol) | Contract types and the client of the kernel (Ring 0) |
| [context](packages/context) | What a model gets to read, and how it is shortened |
| [tools](packages/tools) | The tools of a run and the gate in front of them |
| [router](packages/router) | What is known about each model, and which one a task gets |
| [orchestrator](packages/orchestrator) | How several agents do one task |
| [hooks](packages/hooks) | Scripts around the events of a run, which can refuse and never allow more |
| [mcp](packages/mcp) | MCP servers as tools |
| [importers](packages/importers) | Reads instructions, skills, helpers and settings that other coding agents have left |
| [bff](packages/bff) | The local web server behind the page |
| [gateways](packages/gateways) | The local API, signed webhooks, the core for message channels, and WhatsApp |
| [cron](packages/cron) | Scheduled jobs: when they are due, and their scheduler |
| [backends](packages/backends) | A command in a container or on another computer |
| [browser](packages/browser) | The browser of a run, and the door that judges each address |
| [acp](packages/acp) | The server for editors that speak the Agent Client Protocol |
| [voice](packages/voice) | Voice notes in, sound out |
| [organ-sdk](packages/organ-sdk), [templates](templates) | The kit that checks a plugin (Ring 0), and eight plugins to begin with |
| [testkit](packages/testkit) | Played providers, faults and the offline demo, for tests |
| [apps/web](apps/web) | The page in the browser (React) |
| [apps/desktop](apps/desktop) | The app for macOS (Tauri): a window around that page, and a sign in the menu bar |
| [python/harness_eval](python/harness_eval) | The judge: arena, graders, statistics, gate, examiner of models (Ring 0) |
| [python/harness_evolve](python/harness_evolve) | The engine: observe, propose, prove, rollout |
| [python/harness_memory](python/harness_memory) | Notes, search, sessions, skills |
| [python/harness_experiments](python/harness_experiments) | Runs the five experiments and writes their report |
| [python/harness_voice](python/harness_voice) | Starts the speech programs of this computer |
| [python/harness_protocol](python/harness_protocol) | Contract types and the Python client of the kernel (Ring 0). The tests of all Python packages are in [python/tests](python/tests) |
| [evals](evals) | Tasks: `dev` (open), `frozen` (never changed), `contracts`, `experiments`, and the `generator` of unseen ones |
| [defaults](defaults) | What comes with the program: profiles, skills, rules, permissions, hooks |
| [policy](policy), [schemas](schemas) | Rules of the gate, levels of models, the list of Ring 0, licenses; and the contracts with their examples |
| [scripts](scripts) | Setup, checks, code generation, seal |
| [vendor/pi-agent](vendor/pi-agent), [reuse](reuse) | The inner loop, taken over from another project with its license; and the list of everything that was taken over |
| [docs](docs) | Plan, decisions, evidence, traces and the [guides](docs/guides) |

## Built, but not a command, or not tried with the real thing yet

One part has code and tests and no command in `sisyphus`: the teaching of a small model by a strong one, a program of its own
([DISTILLATION.md](docs/guides/DISTILLATION.md)). What it has found waits in `sisyphus learn` for a yes.

WhatsApp ([WHATSAPP.md](docs/guides/WHATSAPP.md)), Docker, a distant computer, a foreign editor and the recording of the screen
([`learn show`](docs/guides/CLI.md#show-it-once)) have commands and tests, and nobody has tried them with the real thing yet.

Features that change how a run works are flags, and all of them are off by default (`sisyphus flags`).

## Planned, not there yet

None of this works yet. The [road](README.md#the-road-to-10) says how far each stage is.

<!-- What stands here is compared with the program by docs/guides/check/tests/test_today.py. -->

- The harness applies a change of the program's own code by itself, through the same gate. Today it writes that change as a folder with a patch
  (`python -m harness_evolve core`), and nothing of it is used until a person merges it. A new tool it can write already (`sisyphus grow`)
- A route that is marked `unavailable` answers 501 `ERR_UNAVAILABLE` with its reason ([API.md](docs/guides/API.md))
- Not built: a public list of plugins. A release is built from a checkout, and none is published yet ([INSTALL.md](docs/guides/INSTALL.md))
- Windows: its rules are written ([WINDOWS.md](docs/guides/WINDOWS.md)), and nothing of them has run there
- Linux: it is configured in the public check and has not run there. All this was tested on macOS on Apple silicon
