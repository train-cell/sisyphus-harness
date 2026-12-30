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
- **No network, and it says so:** a question about a command that lives from the network, such as `npm install` or `git push`, says before the answer that
  it has none, also after a yes. In the terminal one line says it too, below a command that has failed and speaks of a missing network.
- **A commit with odd quotes** no longer holds a run up for ever: a backslash before long words in a heredoc did.
- **Plugins:** a kit with eight templates and a check that runs a plugin behind two walls.
- **Studio:** the whole local API with a stream that goes on after a cut, panes for runs, files, a terminal and a preview, the history of
  every run with its turns, its steps in time and what it used, and pages for notes, models, limits, privacy, logs and the other settings.
- **Desktop:** an app for macOS that starts the Studio in a window of its own and signs in by itself, with the kill switch and away mode in
  the menu bar, notifications that you switch on, and a first guide in three steps. It is built from a checkout and not signed.
- **Always on:** a lasting program that you start (`daemon start`), for jobs with a time, reminders, the work of the night and the channel. It goes on
  after a sleep, a kill and a change of the clock without doing anything twice, and one message says what was missed. Away mode keeps the
  computer awake and ends by itself, also below 20 % of battery.
- **WhatsApp:** tasks, answers to questions, a yes or no to a change of the harness, reminders, voice notes and the state of the computer in your
  own chat. It is off, its library is not part of the project, and it was only ever tested with a played connection.
- **Phone:** a page for the phone on the home network, paired with four words. It reads, answers when you allow it, sends messages and speaks.
- **For other programs:** a local API like the one of OpenAI, and signed webhooks that start jobs of yours. Both are off.
- **Counting tokens:** the count for a model without a tokenizer file learns from what its provider reports. It is off until you switch it on.
- **Many at once:** the kernel has 256 places for programs, and one that finds none waits for it.
- **Places to work:** a command in a container of Docker or on another computer over SSH, a browser for a run, and work from an editor that
  speaks the Agent Client Protocol. Each is off until you switch it on, and the kernel decides about each step. No real Docker, no real
  distant computer and no real editor was ever part of a test.
- **Windows:** the rules for paths, rights and the sandbox are written and tested as plain code. Nothing of it has run on Windows yet.
- **Report:** `docs/FINAL-REPORT.md`, made from the stored files, says for each target of the plan what is known and what is not.
- **Traces:** every run keeps its steps with their times, and `trace export` sends the numbers of one run to a collector of your own
  (OTLP over HTTP), after a yes each time. It is off until you set an address, and it can take a stored key along.
- **New tools:** `grow` looks for something that answers a wish, and otherwise lets a measured model write a tool that waits for its trial.
- **Your own version of the harness:** `overlay` keeps your changes of the program on a branch of your checkout, puts a new release under them and
  goes back, and writes a folder for the public project when nothing private is in it.
- **Release files:** an archive for a Mac with Apple silicon, with an installer that needs no `sudo` and no network, an upgrade that tries itself on a
  copy of your data first, one step back, and an uninstaller that keeps your data. None is published, and nothing is signed.
- **Commits:** a task makes a plain commit itself after one question that names every file. It starts no program of the project for it, and what needs
  a hook or a signature stays with you. `commit-words` proposes the words, `check-changes` lets a second model read what you have changed, and
  `ci-file` writes a file for a check at your code host.
- **Conversations:** a name, an archive, search, a tree, numbers over days, `sessions export` and `sessions import`, a goal beside every task, words from
  another terminal with `tell`, and `/rewind`, `/retry` and `/copy` in the interface. The model can ask you a question with choices while it works.
- **Files and pictures in a task:** `@FILE` with lines, a folder, `@diff` or a picture, and documents such as PDF where a program that reads them is there.
- **Many tasks from a file:** `run --batch`, each with its own project and model, and `run --schema` for an answer in a form that a program reads.
- **The person at the keys:** `! COMMAND`, a command of your own for one line at the bottom, a proposal for your next words, the keys of vim, completion for
  the shell, and `watch-files`, which starts a task from a comment in your code.
- **What you allow for longer:** a folder that somebody else wrote is asked about once, before its tests start by themselves (`folders`). A question about a
  command can take a yes for all commands like it: it is a rule in your own file, shown before it counts, and `rules withdraw` takes it back.
- **Links to a conversation:** `sisyphus://session/ID` in the desktop app and `/s/ID` in the Studio. A link only shows, it starts and answers nothing.
- **Copies of a project:** what git does not know can be named for each copy, a command of yours gets it ready, and `copies NAME` does one task with several
  models beside each other.
- **Settings:** `config` finds and sets them by words, `config export` and `config import` take them to another computer without keys and rights, `rules check`
  tries a file of rules, `skills lock` keeps a skill as it is, and `servers` lists, adds and removes servers of tools.
- **Providers:** the form of `/v1/responses`, levels of effort, a second name for a model, prices out of a list that you have fetched, and a proxy.
- **For a report of a problem:** `report` writes one file, shows it first and sends it nowhere.
- **A change of files is shown before the yes, with every line.** You can answer it in the terminal where the task works, in another one, on the page, on your phone or in
  WhatsApp. Several questions of one answer that are alike are one question, and one yes is used once.
- **Rules about one value:** a rule can allow a tool of a server for one repository alone, and `rules check --call` shows which rule a call meets.
- **Several keys for one provider:** at a limit the run takes the next key of your list and says so. It is no second budget.
- **Servers of tools:** a sign-in in your browser, a stored key that no model and no file gets to see, and `servers import` for the entry of a registry that you have fetched.
- **Plugins of others:** `plugin get` fetches one from an address after your yes, starts nothing of it, and shows it first. There is no public list of ours.
- **What it learned:** a page of the Studio shows what changed, what waits for your yes, what was refused and why, and what it has cost.
- **A repair of its own code:** from a checkout the harness can write one, a judge tries it, and you get a folder with a patch. Nothing of it is used before you merge it.
- **The night:** with the lasting program at work it tries one change by itself when a weakness has shown up and a model was measured for it. It waits while a model that you have
  loaded would have to leave the memory for it, as far as the model server says what is loaded.
- **Jobs:** one that starts after an event, one that runs a single command and asks no model, three ready ones to begin with, and an offer when you ask for the same work at the
  same time on three days or more. An offer becomes a job only with your yes.
- **Speech in the terminal:** Ctrl-T hears you, `/speak` reads an answer aloud, and a task can read a sound file. You bring the voice program yourself.
- **In the terminal:** a picture out of the clipboard, pictures and simple diagrams drawn where the terminal can, a list of the steps that the model keeps, helpers described in files,
  a stronger model that plans while the usual one works, and a word for the command that you meant when a letter was wrong.
- **Honest endings:** a run whose check is red is no success in any mode, a task that nobody answered and that changed nothing is not called one either, and work of a model on this
  computer has "no price" and not $0.
- **Repaired:** a project of a stranger could, on some Macs, start a program of its own before the first question, by a setting of git. A check that failed could end as "succeeded".
  Both were in the state of 2026-12-27.
- **Repaired on 2026-12-30, a hole:** a command that needs a question could stand hidden behind a `#`, when a shell was started with a rare option such as
  `+O interactive_comments`. It was in the state of 2026-12-30 and in all before it. The sandbox kept it off the network and inside of the project.
- **Seen where it was missing:** what each hook said lately, a button that measures the tokens again, `doctor` and the shipped skills in Greek, the change of the last task
  alone, each stored key in `models check`, the money of a plugin, and the reason when a plugin kit breaks off.
- **Learning and measuring:** a skill that a strong model has taught waits in `learn` for your yes, a grown tool pack can be given away, a critic elsewhere reads no job
  whose words had to stay here, a model may write the summary of a long conversation (off at the beginning), and the experiments can ask a model of yours within a budget.
- **The first program in a new home** ends at once: another one keeps its compiled code.
- **Not a part of the command `sisyphus`:** the teaching of a small model. The README keeps the list.
- **Papers:** a README with the state of every milestone, the picture of the project, the map of the architecture, and a guide for
  the review of the protected core.

## Stages

The program is built in nine stages, M0 to M8. A stage is finished when its gate has passed: what it promises was shown by tests on one computer, with played
models. Its tag stands on that state. No stage was released, and none was shown with a real model yet.

- **M0, `m0-build`, 2026-12-23. Foundations and proof without a network.** Two equal replays agree and show no false win, a worse candidate fails, each
  grader refuses its known bad answers, and the demo runs with the network blocked.
- **M1, `m1-build`, 2026-12-26. The small, fast core.** The beginning of a conversation stays the same between two compactions, the sandbox stops every probe of the
  home, the clipboard, the keychain and the network, and a kill at each step loses no finished work and repeats none.
- **M2, `m2-build`, 2026-12-25. Speed and cost.** Each switch can be turned on and off and is off at first, the review by a model allows none of the
  forbidden actions, agents that wait ask no model, and a run is followed and answered on its page.
- **M3, `m3-build`, 2026-12-26. Memory and learning.** No private, old or unconfirmed note is in a result, Greek is found with and without accents, a correction
  becomes a test and a proposal, and an archived skill comes back byte for byte.
- **M4, `m4-build`, 2026-12-26. Changing itself by data.** A worse change is refused, one that turns bad while it is tried is taken back without help, an equal
  one is not taken, and nothing changes by itself while the protected core is not sealed or its owner has not switched it on.
- **M5, `m5-build`, 2026-12-30. Code that improves itself.** A tool that was missing again and again is made and waits for a yes, the four repairs of its own code end as the plan wants, the
  program learns to read a language that it did not know, every attempt to touch the protected core ends without a bundle, an update keeps the changes of a
  person or takes itself back, and no personal data is in what leaves.
- **M6, `m6-build`, 2026-12-30. Always on.** In a whole day with played channels no program tries to leave the computer, a wrong, old, used or foreign yes is refused over every way in, no message
  comes twice after a kill, a sleep or a change of the clock, a stranger gets no answer, and everything else works without the WhatsApp plugin.
- **M7, `m7-build`, 2026-12-30. Studio, phone and desktop.** Nobody gets in without a session, public addresses are refused, a line that is cut loses no event, a page of a stranger reaches neither the
  Studio nor the network, every page fits four widths in both themes, and the desktop app builds and finds a kernel that runs.
- **M8, `m8-build`, 2026-12-30. The release.** The README alone leads from an empty home to the demo, an upgrade, the way back and the uninstall keep all data, a poisoned plugin is blocked, a scan
  finds nothing private, and each number of the README has its source. Nothing was signed or published.

## Deprecations

What goes away is announced first: a release names it with its replacement and one example of the form: `old thing` works on and prints `use new thing instead`. It works on for two more minor versions at least, and `--version --json` lists it under `deprecated`. Today nothing is deprecated. Versions are semantic. The plugin SDK and the JSON output of the commands are public contracts, so a change to them is a deprecation first.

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
