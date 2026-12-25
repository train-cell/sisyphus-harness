# Sisyphus (working name)

A small personal agent harness. It keeps a fast core, treats every other ability as a plugin,
measures its own work and undoes changes that do not help.

> **Status: under construction.** 35 of the 61 parts of the build plan are finished (2026-12-25). There is
> no release yet. The plan is [docs/PLAN.md](docs/PLAN.md); what works today, and how that was proven, is in
> [docs/EVIDENCE-LEDGER.md](docs/EVIDENCE-LEDGER.md). Up to now every model in the tests was a played one:
> the results say that the harness works, not how well a real model does with it.

This is an independent personal project. It is not a competing product and is not affiliated with
any provider. Names of other products appear only as plain references.

## Try it from a clone

You need Rust 1.95 or newer, Node 26, pnpm 12, Python 3.12, uv and git.

```bash
scripts/setup.sh                # installs pinned dependencies inside this folder
scripts/demo.sh                 # a whole task on made-up projects, with a played model, offline
```

Nothing is installed outside the folder, no account is needed and nothing is sent anywhere. The first
start of `setup.sh` downloads the dependencies; after that the network is not needed.

The command line itself needs the kernel, which is built from the sources:

```bash
source scripts/env.sh           # keeps every cache inside this folder
cargo build --locked --workspace
node packages/cli/src/bin.ts doctor
```

`doctor` says what works on this computer, what is missing and what to do next. In the guides the command
is called `sisyphus`; until there is a release, that is `node packages/cli/src/bin.ts`.

## What is there

| Part                                                       | Guide                                                                             |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Work in the terminal, in scripts, with other agents        | [CLI](docs/guides/CLI.md)                                                         |
| Follow, review and approve a run in the browser            | [STUDIO](docs/guides/STUDIO.md)                                                   |
| Notes and old conversations, skills, lessons from sessions | [MEMORY](docs/guides/MEMORY.md), [SKILLS](docs/guides/SKILLS.md), [DISTILLATION](docs/guides/DISTILLATION.md) |
| Jobs with a time, a local API, webhooks, voice             | [CRON](docs/guides/CRON.md), [GATEWAYS](docs/guides/GATEWAYS.md), [VOICE](docs/guides/VOICE.md) |
| Comparing two ways of working                              | [ARENA](docs/guides/ARENA.md), [TASKS](docs/guides/TASKS.md)                      |
| How the harness changes itself, and how it goes back       | [EVOLVE](docs/guides/EVOLVE.md), [PROMOTION](docs/guides/PROMOTION.md)            |

Everything that learns, sends or uses the network beyond the chosen model is off in a fresh home. Not
finished: jobs in the background, plugins, changes of the harness to its own program, WhatsApp, the full
pages in the browser, the phone and desktop surfaces, and installers.

## Contributing and safety

Read [CONTRIBUTING.md](CONTRIBUTING.md) for the way of working and [SECURITY.md](SECURITY.md) for
private reports. The license is [MIT](LICENSE); reused code is listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
