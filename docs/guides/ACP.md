# Work inside your editor

An editor that speaks the Agent Client Protocol (ACP, version 1, [source](../../packages/acp/src/server.ts)) can start the harness and work with it: you write there, and there you see the
words, the calls and the result. It is the same work as at a terminal. A prompt is `sisyphus run`, with the same checks before it, the same limits,
hooks, memory and rules, and the same receipt. It is off until you switch it on.

For another agent that gives it whole tasks there is [`mcp serve`](MCP.md#give-tasks-to-this-program-from-another-agent).

## Set it up

<!-- check: run -->
```bash
sisyphus flags set acp.enabled on
```

Then name the program in the settings of your editor. In Zed, for example:

<!-- check: parse -->
```json
{ "agent_servers": { "sisyphus": { "command": "sisyphus", "args": ["acp"] } } }
```

The editor starts it, and nobody else has to. At a terminal it only says how to set it up. Its options are the ones that a prompt has:

<!-- check: help an editor starts it and speaks with it over a pipe -->
```bash
sisyphus acp --root ~/work/shop --mode accept-edits
sisyphus acp --model local/qwen --local-only --check "make test"
```

- `--root` is the project. Without it, it is the folder in which the editor starts the program. A conversation works in this project or in a folder
  below it, and then it changes nothing outside of that folder. Every other folder is refused, also behind a link, and the server looks again before each
  prompt. A folder below that has a repository of its own, such as a submodule, is a folder of this project all the same.
- `--mode`, `--model`, `--prefer`, `--check`, `--local-only`, `--no-servers`, the limits: as with `run`, for each prompt.
- `--mode` is also the most that a conversation may do. The editor can choose a mode that may do less for a conversation, from the list that it gets:
  after `accept-edits` or `worktree` it has `ask` and `plan` too, and after `ask` only `plan`. It has no way to a mode that may do more (plan §6.2). Every
  conversation begins with the mode of the server, also one of before that began with another one, and the mode does not change while a prompt works.
- `--wait-minutes` is how long a question waits for you (60).

## Questions: no in the editor, yes in a terminal

When a run wants something that no rule allows, the editor shows the question: the whole command, its folder, what it may use and until when. There
is one answer, **No**. To allow it, type what stands under it in a terminal:

<!-- check: help the code belongs to a question of a run -->
```bash
sisyphus approve 36EA-4BCC
```

This is a decision, and it has a reason. The harness is started by the editor over a pipe, and any program can do that. Nothing on that pipe proves
that a person has answered, and editors have settings that allow everything without showing it. The plan does not let a client create a right, or
choose how much it is trusted (plan §6.2). It wants the exact effect shown and asked for, and never a yes by silence (H12). The Studio may say yes because its
person has signed in, also on this computer (Appendix C), and an editor has nothing like that. So an answer of the editor that is not that No counts as
no answer, whatever it says, and the question goes on waiting for the terminal. A No closes it, because less is always allowed.

- **How long:** `--wait-minutes`, but never longer than the time of the run itself. That time goes on while a question waits: 45 minutes, if you have not
  said another one (`--max-minutes`). After that nothing can be allowed any more.
- **Changes of files** in the mode `ask` are shown with every line, and wait for the same yes: in a terminal, on the page or on your phone.
- **A question of a hook**, and the start of an MCP server that is a program, are not kept by the kernel, so no other terminal could answer them. They are a no
  here, as with `run --detach`, and the conversation says so.
- **The browser** is not there for a run of an editor, because each of its hosts needs your yes.

## Conversations

The second prompt knows the first one. When you open a conversation again, also in a new window or after a crash, the editor gets all of it: your
words, those of the model, its calls and each result, from the first word to the last. Only conversations that an editor began in this project can be
opened. An editor that asks for the list of them gets those, with their first words, their folder and the time of their last work, the one begun last first, and none
of a terminal or of another project.

- One prompt works at a time in a conversation, and none works while the conversation is being shown. Two conversations can work beside each other.
- A conversation works in the folder with which the editor has opened it last. Opened again in another folder below the project, it changes nothing outside
  of that one from then on. Opened in the folder of the project itself, it keeps the places that it had.
- **Cancel** ends the run and what it has started, and the prompt says `cancelled`.
- **Close the editor**, and the run is cancelled as with Ctrl-C. The same happens when the editor is killed. When the server itself is killed, the kernel
  notices it after some seconds, ends the commands of the run and marks it as failed. No program is left, and the next prompt goes on with the
  conversation.
- What a model says stands in its messages. What the harness says stands in thoughts, in the question and in a result of its own, so the words of a model
  cannot pass for one of them. A question and a result are shown letter by letter, because Markdown can hide a part of a command.

## What it takes

Text, links to files, and files that the editor sends along: the one that is open, or the lines that you have chosen in it. No pictures and no sound. At
most 64 KiB for the words of one prompt and 16 MiB for one message ([source](../../packages/acp/src/server.ts)).

- **A link** reaches the model as the path of the file, and the model reads it when it wants to.
- **A file that comes along** reaches it at once, as a file with `@` does ([USE.md](USE.md)): as evidence and no order, eight at most, and all of them
  together in a fifth of what the model can read at once ([source](../../packages/cli/src/work/attach.ts)). The conversation says in one line what went along,
  or why it did not. When you have chosen a part of a line, the model gets the whole line.
- **What is not saved yet** goes along as it stands in the window, without what looks like a key, and the model hears that the disk has another text. Its
  tools read and change the file on the disk, so save before you let it change something.
- **The rules hold as for `read`.** A closed file such as `.env` stays out, also when the editor sends its text, and so does a file outside of the
  project. A text that has no file yet, or an older one out of git, is judged by the name in its address. When no rule closes this name it goes
  along: whoever sends it wants it read.

The MCP servers in the settings of your editor do not start here, and the conversation names them once. This is a decision too, and the protocol asks for
the other one. Such a server is a program of its own that no sandbox holds, and the plan lets one start only after a yes of the person that is bound to its
exact content (§6.1, Ring 2B), which a client cannot give for them (§6.2). Set up in the project what a run needs ([MCP.md](MCP.md)). A server there that
is a program asks before it starts, so a run at a terminal can have it, and one in the editor cannot (see the questions above).

The harness does not ask the editor for files or terminals: it reads and changes files itself, through the kernel. Of a file that you have not saved it
knows only what the editor has sent along with your words.

## When something does not work

What the server says beside the protocol is on stderr, and most editors have a window for that. Nothing but the protocol is ever on stdout.

| You see | What it is |
|---|---|
| `the server for editors is switched off` | the switch: `sisyphus flags set acp.enabled on` |
| `the folder lies outside of the project of this server` | the editor has opened another folder. Name its project with `--root` |
| `the folder of this session leads to another place now` | a link stands where the folder was, or the folder was moved. Open the conversation again |
| `no such session here; load it first` | the server is a new one. The editor has to open the conversation again |
| `the editor has sent a message of more than 16 MB` | a very large file in the prompt, for example. The server has ended with exit code 2, and its run is cancelled. Start it again and name the file |
| `this server takes a file of a prompt as text only` | the editor has sent bytes, of a PDF for example. Name the file with a link |
| `… is not attached: a rule closes it` | the model may not read this file, so its text did not go along. The prompt works without it |
| `this mode is not offered` | the mode may do more than the one with which the server was started (`--mode`) |

## Not there

- The editor cannot change the model of a conversation (`config_option`): `--model` and `--prefer` say it for the server.
- The list knows the 500 newest conversations of the project, those of every surface counted. An older one opens in an editor that remembers it.
- Tested with a small editor of the tests, which reads and writes the protocol line by line, and with no editor of anybody else.
- An editor reads the words of a model as Markdown. Whether it loads a picture that is named there is the decision of that editor.
