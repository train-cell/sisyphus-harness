# Compared with other agents

This page puts Sisyphus beside eight other programs that let a language model work on a computer: Claude Code, Codex, Pi, Hermes Agent, Google
Antigravity, OpenCode, Gemini CLI and Goose. Three more are named where their notes had something new: Cline, Crush and Aider. It says first what the others do better.

**Read it with care.** This project wrote it about itself. The others were read and not tried: what stands here about them comes from their own pages on
2026-12-28, for Antigravity on 2026-12-29, and each claim links to the page. When a program is not named beside a feature, that only means that its pages did
not lead us to it. All of them change every week. No program was measured against another one here, so nothing on this page says which one solves more tasks
([BENCHMARKS](BENCHMARKS.md)).

## The short answer

- **Take one of the others** when you want something that many people use every day, that runs on Linux or Windows, that comes with an account and a model, or that
  works in the cloud while your computer is off. Sisyphus is version 0, one person's project, and not released.
- **Look at Sisyphus** when you want to see and to undo everything that a model did, when a check and not the model has to say that a task is done, when you
  work with a model on your own computer or in Greek, and when a program that improves itself should have to prove it first.

**In numbers.** The features of the others, as their pages and release notes tell them, fill 727 rows, and one feature can stand in the rows of several
programs. On 2026-12-29 Sisyphus had 485 of them and 163 in part; 16 were missing, and 63 are left out on purpose ([how they were
counted](#how-this-page-was-made)). "In part" means that something which the row names is not here, whatever the reason. 143 of the rows are those of
Antigravity: 74 here, 46 in part, 11 missing and 12 left out. That says how much of the others is here. It says nothing about how good it is, and for how
long the others have had it.

## What the others do better

- **They are in use.** Sisyphus has worked with played models in its tests, and by hand with one small model on one computer
  ([what is proven](../README.md#sisyphus)). Aider even publishes how well many models do with it on [225 exercises](https://aider.chat/docs/leaderboards/). There
  is no such number here.
- **They run on more computers.** Claude Code names macOS, Windows and several kinds of Linux in its [requirements](https://code.claude.com/docs/en/setup.md),
  Hermes has [packages for all three](https://hermesagent.com/docs/getting-started/installation), and Codex has [a sandbox for
  each](https://learn.chatgpt.com/docs/agent-approvals-security.md). Antigravity has an app and a sandbox [for all three
  too](https://antigravity.google/docs/sandbox/). Sisyphus was only ever tried on macOS with Apple silicon.
- **You sign in and begin.** Pi signs in to a provider [in the
  browser](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/providers.md), and Claude Code and Codex also work through the
  clouds of companies ([Bedrock](https://code.claude.com/docs/en/amazon-bedrock.md), [the same for Codex](https://learn.chatgpt.com/docs/amazon-bedrock.md)).
  Here you set up each model yourself, with a key or on your own computer. There is no Bedrock, Vertex or Foundry. With Antigravity you sign in with a Google
  account and begin [without paying](https://antigravity.google/pricing/), with models of Google and a weekly limit.
- **They work while your computer is off.** Claude Code has [tasks in the cloud](https://code.claude.com/docs/en/routines.md), and so has
  [Codex](https://learn.chatgpt.com/docs/cloud.md), and Antigravity has [agents in the cloud](https://antigravity.google/docs/remote-agents/) on every
  personal plan. Here everything stops when the computer sleeps.
- **They are where you are.** Claude Code goes on [from a phone anywhere](https://code.claude.com/docs/en/remote-control.md). Hermes answers in [Telegram,
  Slack, Discord, Signal and many more](https://hermesagent.com/docs/user-guide/messaging). Antigravity has [apps for Android, iPhone and
  iPad](https://antigravity.google/docs/mobile/overview/), though not in the European Union, and shows your computer [in any
  browser](https://antigravity.google/docs/remote-control/). Here the phone works at home only, and WhatsApp is the only chat.
- **They have extensions for editors.** Claude Code for [VS Code](https://code.claude.com/docs/en/vs-code.md) and
  [JetBrains](https://code.claude.com/docs/en/jetbrains.md), Codex for [both and Xcode](https://learn.chatgpt.com/docs/codex/ide.md), and Antigravity for [VS
  Code, Visual Studio and Eclipse](https://antigravity.google/docs/ide/extensions/). It also has an editor of its own that [completes what you
  type](https://antigravity.google/docs/ide/tab/). Here an editor has to speak the [Agent Client Protocol](guides/ACP.md).
- **Their commands can reach the network.** In [Codex](https://learn.chatgpt.com/docs/agent-approvals-security.md) you can switch it on, and [Claude
  Code](https://code.claude.com/docs/en/sandboxing.md) can ask you for each place. Here a command of a run has none on this computer, also after your yes. So
  `npm install`, `git pull` and `git push` are for a terminal of your own. That is on purpose, and the question says so before you answer. When a command
  fails, only the terminal and the model read it; the page and the phone show a code.
- **They use a browser and a screen.** Claude Code works in [your own Chrome](https://code.claude.com/docs/en/chrome.md), where you are signed in, and [on the
  screen of a Mac](https://code.claude.com/docs/en/computer-use.md). Hermes [clicks and types](https://hermesagent.com/docs/user-guide/features/browser) in a
  browser. In the app of Antigravity you [watch it click](https://antigravity.google/docs/browser/), and take over where you have to sign in. The browser here
  opens a page, reads it and takes a picture, and nothing more.
- **They have catalogues.** Claude Code installs [plugins from a marketplace](https://code.claude.com/docs/en/plugins/overview.md), and Pi shares [extensions
  through npm and git](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/README.md). Antigravity has a
  [marketplace](https://antigravity.google/docs/marketplace/) with plugins for Google Workspace, GitHub, Notion and others. Here you name the address or the
  folder yourself.
- **They can be rebuilt more freely.** An extension of [Pi](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/extensions.md)
  or a mod of [Claude Code](https://code.claude.com/docs/en/plugins/mods/overview.md) changes the interface itself. No plugin may do that here.
- **They make pictures and videos.** [Codex](https://learn.chatgpt.com/docs/image-generation.md) and
  [Hermes](https://github.com/NousResearch/hermes-agent/releases/tag/v1.1.0) do, and Antigravity [makes pictures](https://antigravity.google/docs/subagents/).
  Nothing here does.
- **Their agents work as a team.** In a swarm of Antigravity named agents [talk on one board](https://antigravity.google/docs/swarm/), and one of them checks
  the others. Its [larger teams](https://antigravity.google/docs/teamwork/) work for hours or days. Here the parts of a task hear of each other only through
  the one that leads.
- **You can talk with them.** Antigravity [listens and answers live](https://antigravity.google/docs/voice-mode/) while it works. Here a program writes down
  what you say, you send it, and it can read the answer aloud.
- **They show more beside the talk.** Antigravity shows [PDF, sound and film](https://antigravity.google/docs/artifacts/), and draws formulas
  ([changes](https://antigravity.google/docs/changelog/)). The page here shows an answer with the signs of its Markdown (`**so**`), and not as it is meant.

## What we found only here

"Only" means: not in the pages that we read on 2026-12-28 and 2026-12-29. If you know better, tell us.

- **A change of the program by itself needs proof.** The old version and the new one do the same tasks, at least 125 pairs of runs, and a judge that the
  program cannot change decides ([PROMOTION](guides/PROMOTION.md)). Hermes learns too, and faster: it [writes and changes its own
  skills](https://hermesagent.com/docs/user-guide/features/skills), and a [curator](https://hermesagent.com/docs/user-guide/features/curator) puts unused ones
  away. In the pages that we read we found no trial against the version before. Claude Code has a trial for a plugin, `claude plugin eval`, that you start
  yourself ([changes](https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md)). Antigravity [proposes a rule or a
  skill](https://antigravity.google/docs/commands/learn/) out of your corrections and asks you first, as `learn` does here. Such a lesson of yours is not
  tried against the old version here either: you read it and decide. So far the trial has only been shown with played models. An improvement by a real one is
  still to come.
- **A model earns its rights.** It shows in fresh exercises what it can do here before it may propose a change of the harness ([ABILITY](guides/ABILITY.md)).
- **Every run says what its "done" stands on.** A run whose check failed or did not run is no success, whatever the model writes ([CLI](guides/CLI.md)). Where
  no check is known, `succeeded` only means that the run came to its end, and the receipt says that you have to judge the answer. Hermes comes close: you can
  give a goal [a command that has to pass](https://hermesagent.com/docs/user-guide/features/goals) before it counts as done. The goal of Antigravity asks for
  evidence too, and ends [when the agent declares it complete](https://antigravity.google/docs/commands/goal/).
- **A program that calls this one cannot say yes.** An editor or another agent on this computer may say no for you. A yes is yours, at the terminal or on the page
  ([ACP](guides/ACP.md), [MCP](guides/MCP.md)).
- **Greek is a first language** in the tasks, on the pages of the Studio and in the tests ([GREEK](guides/GREEK.md)). Most messages of the commands are still
  in English. The app of Antigravity speaks [30 languages](https://antigravity.google/docs/settings/), without Greek, and its command line speaks English. Hermes
  brings [17](https://hermesagent.com/docs/user-guide/features/language-packs), without Greek too, and anybody can add one.

## Feature by feature

"Here" is what the program does today, with the guide that shows it. Whatever learns, sends or listens is off until you switch it on. The last column
has examples, and is not complete.

### The work

| What | Here | Others, for example |
| --- | --- | --- |
| Plan first, change nothing | `run --mode plan`, `/mode plan`. With `run --plan-with MODEL` you see the plan and are asked before the work begins ([CLI](guides/CLI.md)). In the Studio you can comment on its lines | [Claude Code](https://code.claude.com/docs/en/permission-modes.md), [Codex](https://learn.chatgpt.com/docs/developer-commands.md), [Antigravity](https://antigravity.google/docs/implementation-plan/) |
| Words to a task that works | Enter while it works, or `tell` from another terminal | [Codex](https://learn.chatgpt.com/docs/developer-commands.md), [Antigravity](https://antigravity.google/docs/cli/reference/) |
| Go back, with the files | `rewind RUN --turn N`. It also brings back what commands changed, and can be undone | [Claude Code](https://code.claude.com/docs/en/checkpointing.md), [Hermes](https://hermesagent.com/docs/user-guide/checkpoints-and-rollback), [OpenCode](https://opencode.ai/docs/snapshots), [Antigravity](https://antigravity.google/docs/cli/conversations/), whose app can also leave the files alone |
| Go on until something is true | `run --until`, `/until`. What is missing goes back to the model three times at most, and then the task ends as failed | [Claude Code](https://code.claude.com/docs/en/goal.md), [Antigravity](https://antigravity.google/docs/commands/goal/), without a limit of rounds |
| A goal beside every task of a conversation | `/goal`, `run --goal`. Nothing begins by itself because of it | [Codex](https://learn.chatgpt.com/docs/developer-commands.md) |
| Several agents on one task | `--split`, `--part`, `--script`. The one that leads puts their work together, and they do not talk with each other. The terminal shows what each one does, and the page of the run also what it costs | [Claude Code](https://code.claude.com/docs/en/agent-teams.md), where they do, [Hermes](https://hermesagent.com/docs/user-guide/features/delegation), and [Antigravity](https://antigravity.google/docs/swarm/), where they do too |
| Work by the clock | `cron task`, and `cron command` for one command without a model ([CRON](guides/CRON.md)). They need `daemon start`, and a computer that is awake | [Claude Code](https://code.claude.com/docs/en/scheduled-tasks.md), [Codex](https://learn.chatgpt.com/docs/automations.md), [Hermes](https://hermesagent.com/docs/user-guide/features/cron), [Antigravity](https://antigravity.google/docs/commands/automation/) |
| A second look at changes | `check-changes`, also for a stack of branches; a file for GitHub and GitLab ([CI](guides/CI.md)) | [Claude Code](https://code.claude.com/docs/en/code-review-local.md), [Codex](https://learn.chatgpt.com/docs/developer-commands.md) |
| One model plans, another one works | `run --plan-first` or `--plan-with MODEL` for one task, `orchestration.planned` for all, off until you switch it on | [Antigravity](https://antigravity.google/docs/models/), with models of Google and of Anthropic |
| A question beside the task | `/aside`, out of the conversation alone | [Antigravity](https://antigravity.google/docs/commands/btw/), which also looks into the files |
| A formatter after each edit | `config/formatters.json` | [OpenCode](https://opencode.ai/docs/formatters) |

### Safety

| What | Here | Others, for example |
| --- | --- | --- |
| Questions before something happens | four modes, rules for commands, files and servers, and a yes that counts from now on ("always") ([SECURITY](../SECURITY.md)) | [Claude Code](https://code.claude.com/docs/en/permissions.md), [OpenCode](https://opencode.ai/docs/permissions), [Gemini CLI](https://github.com/google-gemini/gemini-cli/blob/main/docs/reference/policy-engine.md). Pi [does not ask before each call](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/security.md). Antigravity has [rules](https://antigravity.google/docs/permissions/) for commands, files, addresses and servers, and a preset that asks nothing |
| A rule about one value of a tool of a server | `[[tool]]` in the rules, for exact texts and no patterns ([CLI](guides/CLI.md#a-task)) | [Claude Code](https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md), since 2.1.352 |
| A sandbox for commands | on from the first run, without any network. Tried on macOS only | Codex has it [on by default, for three systems](https://learn.chatgpt.com/docs/agent-approvals-security.md). In Claude Code [you turn it on](https://code.claude.com/docs/en/sandboxing.md). Pi leaves it to [a container](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/containerization.md). Antigravity has it [on by default in its app, for three systems](https://antigravity.google/docs/sandbox/), and it can open the network for chosen addresses |
| A model answers the questions | `trust.auto_review`, off until you switch it on | [Codex](https://github.com/openai/codex/releases/tag/rust-v0.180.0), [Claude Code](https://code.claude.com/docs/en/permission-modes.md), [Antigravity](https://antigravity.google/docs/cli/modes/), on by default at the command line for personal accounts, where its sandbox works. Its page does not say what does the looking |
| A new folder is asked about | once, before its tests or servers would start | [Gemini CLI](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/trusted-folders.md), [Pi](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/security.md), [Antigravity](https://antigravity.google/docs/workspace-trust/) |
| What the maker hears of your use | nothing is sent | [Antigravity](https://antigravity.google/docs/settings/) has a switch for it |
| Keys stay out of what a model reads | the kernel keeps them, and takes them out of outputs and records | [Crush](https://github.com/charmbracelet/crush/releases/tag/v1.1.0), which also writes them back into files |
| Several keys for one provider | the next one takes over at a limit, and the run says which one ([CLI](guides/CLI.md#several-keys-for-one-provider)). Tried with played providers alone | [Hermes](https://hermesagent.com/docs/user-guide/features/credential-pools) |
| Programs of yours at certain moments (hooks) | ten moments. A guard that breaks says no. After a call it hears how the call ended, and cannot change the result | [Claude Code](https://code.claude.com/docs/en/hooks.md), [Goose](https://github.com/aaif-goose/goose/releases/tag/v1.64.0), [Antigravity](https://antigravity.google/docs/hooks/), where a hook can put another result in its place. One that breaks there lets the call go on |

### What it knows and uses

| What | Here | Others, for example |
| --- | --- | --- |
| Instructions in files | `AGENTS.md` and `CLAUDE.md`, also of folders below | [Claude Code](https://code.claude.com/docs/en/memory.md), [Codex](https://learn.chatgpt.com/docs/agent-configuration/agents-md.md), [Antigravity](https://antigravity.google/docs/rules/) |
| Memory | notes in files that you can edit. A run reads them once you switch that on, and what a model wants to remember waits for your yes ([MEMORY](guides/MEMORY.md)) | [Claude Code](https://code.claude.com/docs/en/memory.md), [Hermes](https://hermesagent.com/docs/user-guide/features/memory). Antigravity keeps what you teach it [as rules and skills](https://antigravity.google/docs/commands/learn/) |
| Skills | the open `SKILL.md` format ([SKILLS](guides/SKILLS.md)) | [Claude Code](https://code.claude.com/docs/en/skills.md), [Codex](https://learn.chatgpt.com/docs/build-skills.md), [Hermes](https://hermesagent.com/docs/user-guide/features/skills), [Antigravity](https://antigravity.google/docs/skills/) |
| Servers of tools (MCP) | as a client and as a server, with a sign-in in the browser ([MCP](guides/MCP.md)). It speaks the revision of 2025-11-25 | [Claude Code](https://code.claude.com/docs/en/mcp.md), [OpenCode](https://opencode.ai/docs/mcp-servers), [Antigravity](https://antigravity.google/docs/mcp/), where a server can also bring [a page of its own](https://antigravity.google/docs/mcp-apps/). Pi already speaks [the one of 2026-07-28](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/CHANGELOG.md) |
| Helpers that a file describes | `config/agents/NAME.md`, and `@NAME` in a task. One of a project works after your yes to its text | [Claude Code](https://code.claude.com/docs/en/sub-agents.md), [Antigravity](https://antigravity.google/docs/subagents/), where you can write to one while it works |
| A list of steps that the model keeps | `tools.steps`, off until you switch it on | [Gemini CLI](https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/todos.md) |
| How far a long call to a server is | on the screen, in the output and on the page | [Codex](https://github.com/openai/codex/releases/tag/rust-v0.180.0) |
| A workflow that you show once | `learn show`: you change the steps and say yes to the text. It records the screen of a Mac when you allow that, and nobody has tried this on a real screen | [Codex](https://learn.chatgpt.com/docs/extend/record-and-replay.md) |
| A short question to a stronger model | `advisor`, at most three times in a run | [Claude Code](https://code.claude.com/docs/en/advisor.md) |
| Several calls in one script | `tools.code_mode`, off until you switch it on, and then only for a model whose [profile](guides/CLI.md#profiles) allows it | [Claude Code](https://code.claude.com/docs/en/code-mode.md), as an experiment |
| Definitions, references, errors after an edit | an index of its own, and language servers that you have | [Claude Code](https://code.claude.com/docs/en/plugins/code-intelligence.md), [Hermes](https://hermesagent.com/docs/user-guide/features/lsp) |
| A map of the whole project in each request | not here: the index answers when it is asked | [Aider](https://aider.chat/docs/repomap.html) |

### Where you use it

| What | Here | Others, for example |
| --- | --- | --- |
| Screen reader | `--reader`, with the interface and every command. Nobody has tried it with a real one | [OpenCode](https://github.com/anomalyco/opencode/releases/tag/v2.6.7) |
| Diagrams in the terminal | flowcharts and sequences of Mermaid as text, in the width of the screen. The other kinds stay as they are written | [Pi](https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/CHANGELOG.md), [Antigravity](https://antigravity.google/docs/artifacts/), also as a picture |
| An answer to one chosen message | `/reply`, and a button beside each answer in the Studio. The model gets its beginning, and from the terminal its number too | [Hermes](https://github.com/NousResearch/hermes-agent/releases/tag/v1.1.0) |
| Pictures in the terminal | drawn below their line where the terminal says that it can, by the way of kitty or of iTerm2. Never inside of tmux | [Crush](https://github.com/charmbracelet/crush/releases/tag/v1.1.0) |
| A picture from the clipboard | `/paste`, for a model that sees | [Claude Code](https://code.claude.com/docs/en/interactive-mode.md), [Antigravity](https://antigravity.google/docs/cli/reference/) |
| A link that opens a conversation | `/s/ID` in the Studio, and a link for the desktop app. It shows and does nothing else | [OpenCode](https://github.com/anomalyco/opencode/releases/tag/v2.4.4), [Claude Code](https://code.claude.com/docs/en/deep-links.md), and [Antigravity](https://antigravity.google/docs/features/), where a link also brings words |
| Page in the browser | the Studio, on this computer only ([STUDIO](guides/STUDIO.md)) | [OpenCode](https://opencode.ai/docs/cli/web), [Antigravity](https://antigravity.google/docs/cli/hub/) |
| Desktop app | for macOS, built by you and not signed. `app SESSION` opens it at a conversation ([DESKTOP](guides/DESKTOP.md)) | [Claude Code](https://code.claude.com/docs/en/desktop.md), [Codex](https://learn.chatgpt.com/docs/app.md), [Hermes](https://hermesagent.com/docs/user-guide/desktop), [Antigravity](https://antigravity.google/docs/overview/) |
| Inside an editor | over the Agent Client Protocol, with the open file, also when it is not saved | [OpenCode](https://opencode.ai/docs/cli/acp), [Crush](https://github.com/charmbracelet/crush/releases/tag/v1.2.0), [Antigravity](https://antigravity.google/docs/ide/extensions/acp/) |
| Your voice | a program on this computer hears you, once you have set one up, and you send the text yourself ([VOICE](guides/VOICE.md)) | [Claude Code](https://code.claude.com/docs/en/voice-dictation.md), [Antigravity](https://antigravity.google/docs/voice-mode/) |
| Sound as something to read | `read` and `@` give the words in a WAV, MP3, M4A or Ogg file, as the same program hears them ([CLI](guides/CLI.md#sound-files)) | [OpenCode](https://github.com/anomalyco/opencode/releases/tag/v2.4.6), with the models of Google |
| Docker or another computer | places that you set up once, off until you switch them on. You are asked about every single command there ([BACKENDS](guides/BACKENDS.md)) | [Hermes](https://hermesagent.com/docs/user-guide/docker) |
| For other programs | a local API like the one of OpenAI, and signed webhooks ([GATEWAYS](guides/GATEWAYS.md)). Two small clients, not on npm or PyPI | [Hermes](https://hermesagent.com/docs/user-guide/features/api-server), [Codex](https://learn.chatgpt.com/docs/app-server.md), [Antigravity](https://antigravity.google/docs/sdk/overview/), with a Python package on PyPI |

### What it did, and what it cost

| What | Here | Others, for example |
| --- | --- | --- |
| Limits before the money is spent | for a run, a day and a month; a call that could go over is not sent | [Antigravity](https://antigravity.google/docs/sdk/sessions/) in its Python package, for calls and tokens. Not looked for in the others |
| Why the cache was missed | `costs --run`, `/context` | [Claude Code](https://code.claude.com/docs/en/prompt-caching.md) says how to check it |
| What the model thought | `inspect RUN --turn N`, after the turn and not while it comes in | [Codex](https://github.com/openai/codex/releases/tag/rust-v0.180.0) can ask for a summary |
| Traces for a collector | `trace export`, for one run after your yes ([TRACES](guides/TRACES.md)) | [Claude Code](https://code.claude.com/docs/en/monitoring-usage.md), [Gemini CLI](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/telemetry.md), [Antigravity](https://antigravity.google/docs/sdk/observability/) in its Python package |

## Not here on purpose

These were looked at and left out, because each breaks a rule of this project ([PLAN](PLAN.md)): it stays on your computer, it pays nobody by itself, and no
program gets around your yes.

- Work in the cloud, links that share a conversation, and voices or pictures from a paid service.
- Your own browser with your accounts in it, and control of the whole screen.
- The network for a command of a run on this computer ([above](#what-the-others-do-better)).
- A plan for people used as an interface for programs. The provider decides about that, not a program.
- A switch that turns every question off, and code of a stranger inside of the screen on which you say yes. So a server of tools cannot bring a page of its own.
- Agents of one task that talk with each other. The one that leads hears each of them, so that you can read later why something was done.
- Deleting a conversation. It can leave the lists, and its record stays.
- An update that installs itself.

## Not here yet

Nothing in this list is against a rule of this project. It is not built.

- **Bedrock, Vertex and Foundry**, acting on a page in the browser, and the newest revision of MCP: all of them stand above.
- **One more try after the automatic review has said no.** Codex has [`/approve`](https://learn.chatgpt.com/docs/developer-commands.md) for that.
- **A stop from the phone.** Its page reads, answers, writes and speaks, and has no way to end a run. That is for the terminal and for the page of this
  computer.
- **An image for Docker** with the program in it. Hermes [has one](https://hermesagent.com/docs/user-guide/docker).
- **Video as something to read.** OpenCode [reads it](https://github.com/anomalyco/opencode/releases/tag/v2.4.6) with the models of Google.
- **Small things that Antigravity has:** [changing a command](https://antigravity.google/docs/cli/reference/) before you say yes to it, input for a [command
  that works in the background](https://antigravity.google/docs/hooks/), a message to [one helper](https://antigravity.google/docs/subagents/) while it works,
  a hook that [changes the result of a call](https://antigravity.google/docs/hooks/), titles for the parts of a long conversation and [a layout for people who
  write no code](https://antigravity.google/docs/features/), and the microphone of this computer for [a session on another
  one](https://antigravity.google/docs/cli/commands/voice/).
- **Larger ones:** an editor with completion, formulas in an answer, and recordings and measurements of [a page in the
  browser](https://antigravity.google/docs/browser/).

## What nobody has tried here

- **Linux and Windows.** The part of the sandbox for Linux is written and has never run. Windows does not work ([WINDOWS](guides/WINDOWS.md)).
- **A provider that costs money.** Every one in a test was played.
- **Real things of other people:** several keys at a real provider, the recording of a real screen, a phone, an editor, a sign-in at a server of tools,
  WhatsApp, Docker, a password manager, a screen reader, and the file that `ci-file` writes, at GitHub or GitLab.
- **Other people.** Nobody but the person who builds it has used it.

## How this page was made

On 2026-12-26 and 2026-12-28 the public documentation and the release notes of the others were read, and on 2026-12-29 those of Antigravity: Claude Code up to
2.1.358, Codex 0.180.0, Pi 1.12.0, Hermes 1.1.2, OpenCode 2.6.7, Antigravity with its app 2.43.1 and its command line 1.5.30, Gemini CLI 0.75.0-preview, Goose
1.64.0, Cline CLI 3.0.77, Crush 1.2.0, and Aider up to its last change in May 2026. Of Antigravity the pages for companies and most of the older release notes
were left out. Each feature became a row. A row counts as "here" only when it has a test, or for the desktop app and the installation a whole set of tests.
The tests of all rows of that day were seen green on 2026-12-28. On 2026-12-29 those of the new and the changed rows were run again, and for the others we
looked that they are still there. Where a row needs a model, it was a played one. We counted the rows ourselves, and left out what Sisyphus has and the pages
of the other program did not name. The list of rows is not in the repository.

**The first count was too kind.** It said 539 here and 111 in part. In the evening of 2026-12-29 a second reader held 80 rows, drawn by chance, against the
source, the help texts and the tests. Ten were wrong: seven said "here" where a part was missing, and three named the wrong way to it. So every row that said
"here" or "in part" was read once more, and "here" now needs everything that the row names. That lowered 55 rows and raised two, and one more is left out on
purpose. The second reader ran nothing for that. A third one may find more.

The names belong to their owners, and none of them has anything to do with this project. Something wrong or old here is a mistake to be reported
like any other ([CONTRIBUTING](../CONTRIBUTING.md)).
