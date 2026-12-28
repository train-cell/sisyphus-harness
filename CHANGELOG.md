# Changelog

All notable changes are listed here. The project uses semantic versions; the plugin SDK, the JSON
output and the protocol have their own version numbers.

## Unreleased

Finished parts, each with its proof in [docs/EVIDENCE-LEDGER.md](docs/EVIDENCE-LEDGER.md):

- **Foundations:** one check command with license gate, private-data scan and stub audit; contracts for three
  languages; a test kit with played models and an offline demo; the Arena, its tasks, graders and statistics.
- **Core:** the kernel with ledger, store, rules, sandbox, secrets, approvals and budgets; the loop of a run;
  tools, code mode and MCP; edits by anchors and the graph of the code; hooks; a context with a stable
  beginning; the command line, the terminal interface and a benchmark of the computer; words to a run that works,
  long commands in the background, and going back or on from any message together with its files.
- **Speed and cost:** profiles and a benchmark of models, a router, several agents at one task, review by a second
  model, compaction in the background, work by outside programs, the page of one run, five experiments.
- **Memory and learning:** notes, search in Greek and English, old conversations, lessons from corrections,
  skills with a curator, a recorder and distillation.
- **Changing itself:** observer, proposed changes, the gate that judges them, use in steps with an automatic way
  back, rights of a model by its measured ability, and a brake; a search for better switches, a radar for news,
  an account of what a change costs and saves, a pilot that plays the whole way, and an archive for plugins that nobody uses.
- **Plugins:** a kit with eight templates and a check that runs a plugin behind two walls.
- **Studio:** the whole local API with a stream that goes on after a cut, panes for runs, files, a terminal and a preview, the history of
  every run with its turns, its steps in time and what it used, and pages for notes, models, limits, privacy, logs and the other settings.
- **Desktop:** an app for macOS that starts the Studio in a window of its own and signs in by itself, with the kill switch and away mode in
  the menu bar, notifications that you switch on, and a first guide in three steps. It is built from a checkout and not signed.
- **Always on:** a lasting program for jobs with a time, reminders and the work of the night, which goes on after a sleep, a kill and a change
  of the clock without doing anything twice; and away mode, which keeps the computer awake and ends below 20 % of battery.
- **WhatsApp:** work, answers to questions, a yes or no to a change of the harness, reminders, voice notes and the state of the computer in your
  own chat. It is off, and it was only ever tested with a played connection.
- **Counting tokens:** the count learns from what a provider reports, and stays off until it shows that it helps.
- **Many at once:** the kernel has 256 places for programs, and one that finds none waits for it.
- **Places to work:** a command in a container of Docker or on another computer over SSH, a browser for a run, and work from an editor that
  speaks the Agent Client Protocol. Each is off until you switch it on, and the kernel decides about each step. No real Docker, no real
  distant computer and no real editor was ever part of a test.
- **Windows:** the rules for paths, rights and the sandbox are written and tested as plain code. Nothing of it has run on Windows yet.
- **Report:** `docs/FINAL-REPORT.md`, made from the stored files, says for each target of the plan what is known and what is not.
- **Traces:** every run keeps its steps with their times, and `trace export` sends the numbers of one run to a collector of your own
  (OTLP over HTTP), after a yes each time. It is off until you set an address.
- **Always on:** scheduled jobs, a local API like the one of OpenAI, signed webhooks, voice.
- **Without you:** a lasting program that you start (`daemon start`): it begins the jobs of the calendar at their time, does the nightly work and
  keeps the channel open. Away mode keeps the computer awake, and ends by itself. After a sleep, one message says what was missed.
- **WhatsApp:** tasks, answers, reminders, and your yes or no to a question or to a change of the harness, in your own chat. It is off, its library is
  not part of the project, and no real account was ever connected.
- **New tools:** `grow` looks for something that answers a wish, and otherwise lets a measured model write a tool that waits for its trial.
- **Counting tokens:** the count for a model without a tokenizer file learns from what its provider reports, when you switch that on.

- **Not reached by a command yet:** the voice program, which the WhatsApp channel, the phone page and the Studio use through `python -m harness_voice`, and the teaching of a small model. The README keeps the list.
- **Papers:** a README with the state of every milestone, the picture of the project, the map of the architecture, and a guide for
  the review of the protected core.

## Deprecations

A feature is deprecated in a release, and the release names its replacement with one example of the form: `old thing` stays for one release and prints `use new thing instead`. Only the next major version removes it. Versions are semantic. The plugin SDK and the JSON output of the commands are public contracts, so a change to them is a deprecation first.

## Public contracts

This is the one list of changes for everything that other programs read or write: the CLI JSON, the HTTP
interface, the event stream and the plugin manifests. Their types are in `schemas/`, and
`schemas/README.md` says which change needs which version.

### Contracts 1.0.0 (unreleased)

First version, protocol 1.0. It may still change until the first release.

- **CLI JSON:** `ResultReceipt`, `TaskContract`, `RouteDecision` and `RpcError`.
- **HTTP:** the JSON-RPC messages `RpcRequest`, `RpcSuccess`, `RpcFailure` and `Handshake`. One message has at
  most 4 MiB, and a number has at most 1,000 characters.
- **Events:** `RunEvent`, inside an `RpcNotification`, and `ReplayCursor` to continue after a lost connection.
- **Plugin manifests:** `OrganManifest`, `HookManifest` and `ArtifactManifest`.
