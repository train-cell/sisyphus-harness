# Compared with other agents

This page puts Sisyphus beside seven other programs that let a language model work on a computer: Claude Code, Codex, Pi, Hermes Agent, OpenCode,
Gemini CLI and Goose. Three more are named where their notes had something new: Cline, Crush and Aider. It says first what the others do better.

**Read it with care.** This project wrote it about itself. The others were read and not tried: what stands here about them comes from their own pages on
2026-12-28, and each claim links to the page. When a program is not named beside a feature, that only means that its pages did not lead us to it. All of them
change every week. No program was measured against another one here, so nothing on this page says which one solves more tasks ([BENCHMARKS](BENCHMARKS.md)).

## The short answer

- **Take one of the others** when you want something that many people use every day, that runs on Linux or Windows, that comes with an account and a model, or that
  works in the cloud while your computer is off. Sisyphus is version 0, one person's project, and not released.
- **Look at Sisyphus** when you want to see and to undo everything that a model did, when a check and not the model has to say that a task is done, when you
  work with a model on your own computer or in Greek, and when a program that improves itself should have to prove it first.

**In numbers.** The features of the others, as their pages and release notes tell them, fill 584 rows, and one feature can stand in the rows of several programs. On 2026-12-28 Sisyphus had
453 of them and 75 in part; 6 were missing, and 50 are left out on purpose ([how they were counted](#how-this-page-was-made)). That says how much of the others is here. It says nothing about how
good it is, and for how long the others have had it.

## What the others do better

- **They are in use.** Sisyphus has worked with played models in its tests, and by hand with one small model on one computer
  ([what is proven](../README.md#sisyphus)). Aider even publishes how well many models do with it on [225 exercises](https://aider.chat/docs/leaderboards/). There
  is no such number here.
- **They run on more computers.** Claude Code names macOS, Windows and several kinds of Linux in its [requirements](https://code.claude.com/docs/en/setup.md), Hermes has
  [packages for all three](https://hermesagent.com/docs/getting-started/installation), and Codex has [a sandbox for each](https://learn.chatgpt.com/docs/agent-approvals-security.md).
  Sisyphus was only ever tried on macOS with Apple silicon.
- **You sign in and begin.** Pi signs in to a provider [in the browser](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/providers.md), and
  Claude Code and Codex also work through the clouds of companies ([Bedrock](https://code.claude.com/docs/en/amazon-bedrock.md),
  [the same for Codex](https://learn.chatgpt.com/docs/amazon-bedrock.md)). Here you set up each model yourself, with a key or on your own computer. There is no Bedrock, Vertex or Foundry.
- **They work while your computer is off.** Claude Code has [tasks in the cloud](https://code.claude.com/docs/en/routines.md), and so has
  [Codex](https://learn.chatgpt.com/docs/cloud.md). Here everything stops when the computer sleeps.
- **They are where you are.** Claude Code goes on [from a phone anywhere](https://code.claude.com/docs/en/remote-control.md). Hermes answers in
  [Telegram, Slack, Discord, Signal and many more](https://hermesagent.com/docs/user-guide/messaging). Here the phone works at home only, and WhatsApp is the only chat.
- **They have extensions for editors.** Claude Code for [VS Code](https://code.claude.com/docs/en/vs-code.md) and [JetBrains](https://code.claude.com/docs/en/jetbrains.md), Codex for
  [both and Xcode](https://learn.chatgpt.com/docs/codex/ide.md). Here an editor has to speak the [Agent Client Protocol](guides/ACP.md).
- **They use a browser and a screen.** Claude Code works in [your own Chrome](https://code.claude.com/docs/en/chrome.md), where you are signed in, and
  [on the screen of a Mac](https://code.claude.com/docs/en/computer-use.md). Hermes [clicks and types](https://hermesagent.com/docs/user-guide/features/browser) in a browser. The browser here
  opens a page, reads it and takes a picture, and nothing more.
- **They have catalogues.** Claude Code installs [plugins from a marketplace](https://code.claude.com/docs/en/plugins/overview.md), and Pi shares
  [extensions through npm and git](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/README.md). Here you name the address or the folder yourself.
- **They can be rebuilt more freely.** An extension of [Pi](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/extensions.md) or a mod of
  [Claude Code](https://code.claude.com/docs/en/plugins/mods/overview.md) changes the interface itself. No plugin may do that here.
- **They make pictures and videos.** [Codex](https://learn.chatgpt.com/docs/image-generation.md) and
  [Hermes](https://github.com/NousResearch/hermes-agent/releases/tag/v1.1.0) do. Nothing here does.

## What we found only here

"Only" means: not in the pages that we read on 2026-12-28. If you know better, tell us.

- **A change of the program by itself needs proof.** The old version and the new one do the same tasks, at least 125 pairs of runs, and a judge that the program
  cannot change decides ([PROMOTION](guides/PROMOTION.md)). Hermes learns too, and faster: it [writes and changes its own skills](https://hermesagent.com/docs/user-guide/features/skills),
  and a [curator](https://hermesagent.com/docs/user-guide/features/curator) puts unused ones away. In the pages
  that we read we found no trial against the version before. Claude Code has a trial for a plugin, `claude plugin eval`, that you start
  yourself ([changes](https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md)).
- **A model earns its rights.** It shows in fresh exercises what it can do here before it may propose a change of the harness ([ABILITY](guides/ABILITY.md)).
- **"Done" is what a check says.** A run whose check failed or did not run is no success, whatever the model writes ([CLI](guides/CLI.md)).
- **A program that calls this one cannot say yes.** An editor or another agent on this computer may say no for you. A yes is yours, at the terminal or on the page
  ([ACP](guides/ACP.md), [MCP](guides/MCP.md)).
- **Greek is a first language**, in the tasks, in the interface and in the tests ([GREEK](guides/GREEK.md)).

## Feature by feature

"Here" is what the program does today, with the guide that shows it. The last column has examples, and is not complete.

### The work

| What | Here | Others, for example |
| --- | --- | --- |
| Plan first, change nothing | `run --plan-first`, `/plan` ([CLI](guides/CLI.md)) | [Claude Code](https://code.claude.com/docs/en/permission-modes.md), [Codex](https://learn.chatgpt.com/docs/developer-commands.md) |
| Words to a task that works | Enter while it works, or `tell` from another terminal | [Codex](https://learn.chatgpt.com/docs/developer-commands.md) |
| Go back, with the files | `rewind RUN --turn N`. It also brings back what commands changed, and can be undone | [Claude Code](https://code.claude.com/docs/en/checkpointing.md), [Hermes](https://hermesagent.com/docs/user-guide/checkpoints-and-rollback), [OpenCode](https://opencode.ai/docs/snapshots) |
| Go on until something is true | `run --until`, `/goal` | [Claude Code](https://code.claude.com/docs/en/goal.md) |
| Several agents on one task | `--split`, `--part`, `--script`. The one that leads puts their work together, and they do not talk with each other. The terminal and the page of the run show what each one does and costs | [Claude Code](https://code.claude.com/docs/en/agent-teams.md), where they do, and [Hermes](https://hermesagent.com/docs/user-guide/features/delegation) |
| Work by the clock | `cron task`, and `cron command` for one command without a model ([CRON](guides/CRON.md)). The computer has to be awake | [Claude Code](https://code.claude.com/docs/en/scheduled-tasks.md), [Codex](https://learn.chatgpt.com/docs/automations.md), [Hermes](https://hermesagent.com/docs/user-guide/features/cron) |
| A second look at changes | `check-changes`, also for a stack of branches; a file for GitHub and GitLab ([CI](guides/CI.md)) | [Claude Code](https://code.claude.com/docs/en/code-review-local.md), [Codex](https://learn.chatgpt.com/docs/developer-commands.md) |
| A formatter after each edit | `config/formatters.json` | [OpenCode](https://opencode.ai/docs/formatters) |

### Safety

| What | Here | Others, for example |
| --- | --- | --- |
| Questions before something happens | four modes, rules for commands, files and servers, and a yes that counts from now on ("always") ([SECURITY](../SECURITY.md)) | [Claude Code](https://code.claude.com/docs/en/permissions.md), [OpenCode](https://opencode.ai/docs/permissions), [Gemini CLI](https://github.com/google-gemini/gemini-cli/blob/main/docs/reference/policy-engine.md). Pi [does not ask before each call](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/security.md) |
| A rule about one value of a tool of a server | `[[tool]]` in the rules, for exact texts and no patterns ([CLI](guides/CLI.md#a-task)) | [Claude Code](https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md), since 2.1.352 |
| A sandbox for commands | on from the first run, without any network. Tried on macOS only | Codex has it [on by default, for three systems](https://learn.chatgpt.com/docs/agent-approvals-security.md). In Claude Code [you turn it on](https://code.claude.com/docs/en/sandboxing.md). Pi leaves it to [a container](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/containerization.md) |
| A model answers the questions | `trust.auto_review`, off until you switch it on | [Codex](https://github.com/openai/codex/releases/tag/rust-v0.180.0), [Claude Code](https://code.claude.com/docs/en/permission-modes.md) |
| A new folder is asked about | once, before its tests or servers would start | [Gemini CLI](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/trusted-folders.md), [Pi](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/security.md) |
| Keys stay out of what a model reads | the kernel keeps them, and takes them out of outputs and records | [Crush](https://github.com/charmbracelet/crush/releases/tag/v1.1.0), which also writes them back into files |
| Several keys for one provider | the next one takes over at a limit, and the run says which one ([CLI](guides/CLI.md#several-keys-for-one-provider)). Tried with played providers alone | [Hermes](https://hermesagent.com/docs/user-guide/features/credential-pools) |
| Programs of yours at certain moments (hooks) | ten moments. A guard that breaks says no. After a call it hears how the call ended | [Claude Code](https://code.claude.com/docs/en/hooks.md), [Goose](https://github.com/aaif-goose/goose/releases/tag/v1.64.0) |

### What it knows and uses

| What | Here | Others, for example |
| --- | --- | --- |
| Instructions in files | `AGENTS.md` and `CLAUDE.md`, also of folders below | [Claude Code](https://code.claude.com/docs/en/memory.md), [Codex](https://learn.chatgpt.com/docs/agent-configuration/agents-md.md) |
| Memory | notes in files that you can edit. A run reads them once you switch that on, and what a model wants to remember waits for your yes ([MEMORY](guides/MEMORY.md)) | [Claude Code](https://code.claude.com/docs/en/memory.md), [Hermes](https://hermesagent.com/docs/user-guide/features/memory) |
| Skills | the open `SKILL.md` format ([SKILLS](guides/SKILLS.md)) | [Claude Code](https://code.claude.com/docs/en/skills.md), [Codex](https://learn.chatgpt.com/docs/build-skills.md), [Hermes](https://hermesagent.com/docs/user-guide/features/skills) |
| Servers of tools (MCP) | as a client and as a server, with a sign-in in the browser ([MCP](guides/MCP.md)). It speaks the revision of 2025-11-25 | [Claude Code](https://code.claude.com/docs/en/mcp.md), [OpenCode](https://opencode.ai/docs/mcp-servers). Pi already speaks [the one of 2026-07-28](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/CHANGELOG.md) |
| Helpers that a file describes | `config/agents/NAME.md`, and `@NAME` in a task. One of a project works after your yes to its text | [Claude Code](https://code.claude.com/docs/en/sub-agents.md) |
| A list of steps that the model keeps | `tools.steps`, off until you switch it on | [Gemini CLI](https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/todos.md) |
| How far a long call to a server is | on the screen, in the output and on the page | [Codex](https://github.com/openai/codex/releases/tag/rust-v0.180.0) |
| Several calls in one script | `tools.code_mode`, off until you switch it on | [Claude Code](https://code.claude.com/docs/en/code-mode.md), as an experiment |
| Definitions, references, errors after an edit | an index of its own, and language servers that you have | [Claude Code](https://code.claude.com/docs/en/plugins/code-intelligence.md), [Hermes](https://hermesagent.com/docs/user-guide/features/lsp) |
| A map of the whole project in each request | not here: the index answers when it is asked | [Aider](https://aider.chat/docs/repomap.html) |

### Where you use it

| What | Here | Others, for example |
| --- | --- | --- |
| Screen reader | `--reader`, with the interface and every command. Nobody has tried it with a real one | [OpenCode](https://github.com/anomalyco/opencode/releases/tag/v2.6.7) |
| Diagrams in the terminal | flowcharts and sequences of Mermaid as text, in the width of the screen. The other kinds stay as they are written | [Pi](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/CHANGELOG.md) |
| An answer to one chosen message | `/reply`, and a button beside each answer in the Studio. The model gets its beginning, and from the terminal its number too | [Hermes](https://github.com/NousResearch/hermes-agent/releases/tag/v1.1.0) |
| Pictures in the terminal | drawn below their line where the terminal says that it can, by the way of kitty or of iTerm2. Never inside of tmux | [Crush](https://github.com/charmbracelet/crush/releases/tag/v1.1.0) |
| A picture from the clipboard | `/paste`, for a model that sees | [Claude Code](https://code.claude.com/docs/en/interactive-mode.md) |
| A link that opens a conversation | `/s/ID` in the Studio, and a link for the desktop app. It shows and does nothing else | [OpenCode](https://github.com/anomalyco/opencode/releases/tag/v2.4.4), [Claude Code](https://code.claude.com/docs/en/deep-links.md), where a link also brings words |
| Page in the browser | the Studio, on this computer only ([STUDIO](guides/STUDIO.md)) | [OpenCode](https://opencode.ai/docs/cli/web) |
| Desktop app | for macOS, built by you and not signed. `app SESSION` opens it at a conversation ([DESKTOP](guides/DESKTOP.md)) | [Claude Code](https://code.claude.com/docs/en/desktop.md), [Codex](https://learn.chatgpt.com/docs/app.md), [Hermes](https://hermesagent.com/docs/user-guide/desktop) |
| Inside an editor | over the Agent Client Protocol, with the open file, also when it is not saved | [OpenCode](https://opencode.ai/docs/cli/acp), [Crush](https://github.com/charmbracelet/crush/releases/tag/v1.2.0) |
| Your voice | a program on this computer hears you, and you send the text yourself ([VOICE](guides/VOICE.md)) | [Claude Code](https://code.claude.com/docs/en/voice-dictation.md) |
| Sound as something to read | `read` and `@` give the words in a WAV, MP3, M4A or Ogg file, as a program on this computer hears them ([CLI](guides/CLI.md#sound-files)) | [OpenCode](https://github.com/anomalyco/opencode/releases/tag/v2.4.6), with the models of Google |
| Docker or another computer | places that you set up once ([BACKENDS](guides/BACKENDS.md)) | [Hermes](https://hermesagent.com/docs/user-guide/docker) |
| For other programs | a local API like the one of OpenAI, and signed webhooks ([GATEWAYS](guides/GATEWAYS.md)). Two small clients, not on npm or PyPI | [Hermes](https://hermesagent.com/docs/user-guide/features/api-server), [Codex](https://learn.chatgpt.com/docs/app-server.md) |

### What it did, and what it cost

| What | Here | Others, for example |
| --- | --- | --- |
| Limits before the money is spent | for a run, a day and a month; a call that could go over is not sent | not looked for |
| Why the cache was missed | `costs --run`, `/context` | [Claude Code](https://code.claude.com/docs/en/prompt-caching.md) says how to check it |
| What the model thought | `inspect RUN --turn N`, after the turn and not while it comes in | [Codex](https://github.com/openai/codex/releases/tag/rust-v0.180.0) can ask for a summary |
| Traces for a collector | `trace export`, for one run after your yes ([TRACES](guides/TRACES.md)) | [Claude Code](https://code.claude.com/docs/en/monitoring-usage.md), [Gemini CLI](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/telemetry.md) |

## Not here on purpose

These were looked at and left out, because each breaks a rule of this project ([PLAN](PLAN.md)): it stays on your computer, it pays nobody by itself, and no program gets around your yes.

- Work in the cloud, links that share a conversation, and voices or pictures from a paid service.
- Your own browser with your accounts in it, and control of the whole screen.
- A plan for people used as an interface for programs. The provider decides about that, not a program.
- A switch that turns every question off, and code of a stranger inside of the screen on which you say yes.
- An update that installs itself.

## Not here yet

Nothing in this list is against a rule of this project. It is not built.

- **Bedrock, Vertex and Foundry**, acting on a page in the browser, and the newest revision of MCP: all of them stand above.
- **An image for Docker** with the program in it. Hermes [has one](https://hermesagent.com/docs/user-guide/docker).
- **Video as something to read.** OpenCode [reads it](https://github.com/anomalyco/opencode/releases/tag/v2.4.6) with the models of Google.

## What nobody has tried here

- **Linux and Windows.** The part of the sandbox for Linux is written and has never run. Windows does not work ([WINDOWS](guides/WINDOWS.md)).
- **A provider that costs money.** Every one in a test was played.
- **Real things of other people:** a phone, an editor, a sign-in at a server of tools, WhatsApp, Docker, a password manager, a screen reader, and the file that `ci-file` writes, at GitHub or GitLab.
- **Other people.** Nobody but the person who builds it has used it.

## How this page was made

On 2026-12-26 and 2026-12-28 the public documentation and the release notes of the others were read: Claude Code up to 2.1.358, Codex 0.180.0, Pi 1.12.0, Hermes 1.1.2, OpenCode 2.6.7,
Gemini CLI 0.75.0-preview, Goose 1.64.0, Cline CLI 3.0.77, Crush 1.2.0, and Aider up to its last change in May 2026. Each feature became a row. A row counts as "here" only when a test of
it was seen green on the day of this page. Where a row needs a model, it was a played one. We counted the rows ourselves, and left out what Sisyphus has and the pages of the other program
did not name. The list of rows is not in the repository. Two rows are
of 2026-12-29: several keys for one provider, and a rule about one value of a tool.

The names belong to their owners, and none of them has anything to do with this project. Something wrong or old here is a mistake to be reported
like any other ([CONTRIBUTING](../CONTRIBUTING.md)).
