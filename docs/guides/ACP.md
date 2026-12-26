# Work inside your editor

An editor that speaks the Agent Client Protocol (ACP, version 1) can start the harness and work with it: you write there, and there you see the
words, the calls and the result. It is the same work as at a terminal. A prompt is `sisyphus run`, with the same checks before it, the same limits,
hooks, memory and rules, and the same receipt. It is off until you switch it on (plan H9).

## Set it up

```bash
sisyphus flags set acp.enabled on
```

Then name the program in the settings of your editor. In Zed, for example:

```json
{ "agent_servers": { "sisyphus": { "command": "sisyphus", "args": ["acp"] } } }
```

The editor starts it, and nobody else has to. At a terminal it only says how to set it up. Its options are the ones that a prompt has:

```bash
sisyphus acp --root ~/work/shop --mode accept-edits
sisyphus acp --model local/qwen --local-only --check "make test"
```

- `--root` is the project. Without it, it is the folder in which the editor starts the program. A conversation works in this project or in a folder
  below it, and then it changes nothing outside of that folder. Every other folder is refused, also behind a link.
- `--mode`, `--model`, `--prefer`, `--check`, `--local-only`, `--no-servers`, the limits: as with `run`, for each prompt.
- `--wait-minutes` is how long a question waits for you (60).

## Questions: no in the editor, yes in a terminal

When a run wants something that no rule allows, the editor shows the question: the whole command, its folder, what it may use and until when. There
is one answer, **No**. To allow it, type what stands under it in a terminal:

```bash
sisyphus approve 36EA-4BCC
```

This is a decision, and it has a reason. The harness is started by the editor over a pipe, and any program can do that. Nothing on that pipe proves
that a person has answered, and editors have settings that allow everything without showing it. The plan does not let a client create a right, or
choose how much it is trusted (§6.2). It wants the exact effect shown and asked for, and never a yes by silence (H12). The Studio may say yes because its
person has signed in, also on this computer (Appendix C), and an editor has nothing like that. So an answer of the editor that is not that No counts as
no answer, whatever it says, and the question goes on waiting for the terminal. A No closes it, because less is always allowed.

- **How long:** `--wait-minutes`, but never longer than the time of the run itself. That time goes on while a question waits: 45 minutes, if you have not
  said another one (`--max-minutes`). After that nothing can be allowed any more.
- **Changes of files** in the mode `ask`, a question of a hook, and the start of an MCP server that is a program are not kept by the kernel, so no
  other terminal could answer them. They are a no here, as with `run --detach`, and the conversation says so. To let a run change files, start the
  server with `--mode accept-edits`.
- **The browser** is not there for a run of an editor, because each of its hosts needs your yes.

## Conversations

The second prompt knows the first one. When you open a conversation again, also in a new window or after a crash, the editor gets all of it: your
words, those of the model, its calls and each result. Only conversations that an editor began in this project can be opened.

- One prompt works at a time in a conversation. Two conversations can work beside each other.
- **Cancel** ends the run and what it has started, and the prompt says `cancelled`.
- **Close the editor**, and the run is cancelled as with Ctrl-C. The same happens when the editor is killed. When the server itself is killed, the kernel
  notices it after some seconds, ends the commands of the run and marks it as failed. No program is left, and the next prompt goes on with the
  conversation.
- What a model says stands in its messages. What the harness says stands in thoughts, in the question and in a result of its own, so the words of a model
  cannot pass for one of them. A question and a result are shown letter by letter, because Markdown can hide a part of a command.

## What it takes

Text, and links to files, which the model gets as their path. No pictures, no sound and no files inside of a message. At most 64 KiB for one prompt and
1 MiB for one message.

The MCP servers in the settings of your editor do not start here, and the conversation names them once. Set up in the project what a run needs
([CLI.md](CLI.md)).

The harness does not ask the editor for files or terminals: it reads and changes files itself, through the kernel. A file that you have not saved in the
editor is not there for it.

## When something does not work

What the server says beside the protocol is on stderr, and most editors have a window for that. Nothing but the protocol is ever on stdout.

| You see | What it is |
|---|---|
| `the server for editors is switched off` | the switch: `sisyphus flags set acp.enabled on` |
| `the folder lies outside of the project of this server` | the editor has opened another folder. Name its project with `--root` |
| `no such session here; load it first` | the server is a new one. The editor has to open the conversation again |

## Not there

- The editor cannot change the mode or the model of a conversation (`session/set_mode`, `config_option`), nor list the conversations.
- Tested with a small editor of the tests, which reads and writes the protocol line by line, and with no editor of anybody else.
- An editor reads the words of a model as Markdown. Whether it loads a picture that is named there is the decision of that editor.
