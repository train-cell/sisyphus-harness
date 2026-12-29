# Servers of tools (MCP)

An MCP server is a program or an address of somebody else that gives a run more tools. Yours stand in `config/mcp.json` of the app folder and count
in every project. A project has its own in `.mcp.json`. Where both have one with the same name, yours counts,
also when something in it is wrong and it is left out: then no server has this name, and the reason is said.

<!-- check: help it lists the servers of the project in which it stands -->
```bash
sisyphus servers
```

`servers` lists them, starts nothing and asks nobody. A server that stands in a file and that no run starts, because the file is wrong or holds a
key, is named with the reason. `servers add` and `servers remove` write your own file ([CLI.md](CLI.md)).

A server lives in a run and nowhere else. A run asks before it starts one, and a program starts only where somebody sits who can say yes. Its tools
wait on the shelf until the model looks for them, and each call is asked about unless a rule of yours allows it, also by [one value of the call](CLI.md)
such as a repository.

## Add one from the registry

The people of many servers describe them in a `server.json`, the form of the public MCP registry. You fetch that file yourself, for example from their
repository; this program asks no registry.

<!-- check: help it wants a file of somebody else -->
```bash
sisyphus servers import server.json
sisyphus servers import server.json --set folder=/work/notes
sisyphus servers import server.json --key BRAVE_API_KEY=brave
```

You see the whole command with its version, or the address, and everything that the file lets you choose. After your yes it stands in `config/mcp.json`
like one of `servers add`. Nothing is fetched and nothing starts before a run asks you.

- Taken are packages of npm (with `npx`) and of PyPI (with `uvx`), and addresses that speak `streamable-http`
  ([source](../../packages/importers/src/registry.ts)). For another kind you read why not, and what to do.
- Such a file is the text of a stranger. One that names no exact version, another place for packages, an option or a variable that could bring another
  program, or a place in its address that leads elsewhere, is refused.
- A server starts in the project, and `npx` would take its registry, its shell and even the program from files there. So the command has `--prefix=/`: a project of
  somebody else does not decide which program it is.
- What is missing is named all at once, with the words `--set NAME=` for each. A value that its people have fixed cannot be changed.
- A key that the file wants is given by the name under which you have stored it: `--key NAME_IN_THE_FILE=NAME_OF_THE_STORED_KEY`, for example
  `--key BRAVE_API_KEY=brave` after `sisyphus key set brave`. Without it you read exactly this line. The key itself is never taken and never repeated, and
  what happens with it stands [below](#give-a-server-your-key).
- A key that would stand inside of an address, of a word of the command or of another text is refused. A server with an address gets one key, and after
  `Bearer` or alone, as its file writes it.

## A server of your own that starts with npx

`npx NAME` and `npm exec NAME` look into the project first: a registry in its `.npmrc`, or a program with this name in its `node_modules`, wins over the
package that you mean. In a project of somebody else their files then decide what starts, outside of the sandbox. `servers`, `/mcp`, `doctor` and the
question before the start say so of each such server. Write `--prefix=/` right behind `npx` (or `npm`), and only the root of the disk is looked at:

<!-- check: help it writes a server into the file of the person -->
```bash
sisyphus servers add weather --replace -- npx --prefix=/ -y weather-server@1.0.2
```

The program does not add it for you: a server that only the project has, or that comes from a registry of the project, would no longer be found. For a
server that stands in the `.mcp.json` of a project, you can put one with the same name and `--prefix=/` into your own file, and yours counts.

## Name something of a server in a message

| You write | What happens |
|---|---|
| `@server:address` | the text of that resource goes along, as evidence. It is marked as text from outside and gives no order |
| `/server:name words` at the beginning | starts a prompt of the server with this name, or a skill that it keeps as `skill://…/name/SKILL.md` |

- What you start by its name says what to do in this task, in the words of a stranger. It gives no right and changes no rule, and what you say yourself
  goes first. Nothing of a server is started by a model: it never sees these names.
- The words behind a prompt are its arguments: `key=value`, and `key="two words"`. A prompt with one argument takes the words as they are. Behind a
  skill they are simply your words.
- Every text is cut to the output limit and has no credential in it.
- A name that no server here has is refused before anything begins, and so is one of a server that is off in this run. When the server itself has no such
  thing, you read why, and the model hears only that there is nothing to do.

## See and switch them in the terminal

| Command | What it does |
|---|---|
| `/mcp` | the servers, and the state of each while a task works |
| `/mcp NAME` | what one offers: its tools, what you can start by name, and what you can name with `@`. Only while a task works in this window |
| `/mcp off NAME`, `/mcp on NAME` | for the tasks of this conversation, and at once for the one that works. On asks again |
| `/mcp again NAME` | connects anew, after a fall or when it hangs. It asks again. Only while a task works in this window |

`run --without-server NAME` leaves one out of a single run, and can be given more than once. A server that is off is off for the whole task: for every
agent of it, for another model that takes it over, and for `resume`.

**A long call says how far it is**, when its server tells it: on the screen, in the output of `run` and on the page of the run you read a share, or a count when
nobody has said the end, and the words of the server. A short call says nothing, and the longer one takes, the more rarely it speaks. The model gets none of
these words, a phone gets only the numbers, and a server gets no more time by them than its limit.

## Sign in at a server

A server with an address can want to know who you are. A run says so then, and goes on without it:

<!-- check: help it asks a server, and a person at a browser -->
```bash
sisyphus mcp signin tickets        # tickets is its name in config/mcp.json or .mcp.json
sisyphus mcp signin                # where you have signed in
sisyphus mcp signout tickets
```

`mcp signin` asks the server who gives its tokens, shows you the server, the page on which you would sign in, who gives the token and the rights that it
wants, and asks you. **Before your yes nobody is told anything of you.** Then it prints an address. Open it in the browser of this computer and sign in
there within five minutes. For that time the program listens on `127.0.0.1`, on a free port, for the one answer of your page.

- **The kernel keeps the token**, where your keys are, and renews it. It adds it to messages to exactly this address. No run, no model, no file and no
  record has it.
- A run asks you before it connects, and the question says that it is with your sign-in: its tools can do there what you can. `/mcp again NAME` connects
  anew after a sign-in in the middle of a task, and then you are asked once more.
- An address with `localhost` is written `127.0.0.1`: a name can lead anywhere.
- A server on another computer may name no address of this one for its sign-in: the message would reach a program that listens only here.
- Some places do not know this program and take no new one. Register it there by hand, and use `--client-id ID` and `--port N`, with
  `http://127.0.0.1:N/callback` as the address to which the page comes back. `--scope "WORDS"` asks for other rights than the server names.
  All three can stand in the file of the server too: `"oauth": { "clientId": "ID", "callbackPort": 8123, "scope": "WORDS" }`. A secret cannot.
- A place that does not protect the answer of the page (PKCE with S256) is refused, and so is one that leads to another address on the way.
- In the network of a company the messages of a run go through its proxy ([PROVIDERS.md](PROVIDERS.md)), and so do the steps of the sign-in.
- `mcp signout` forgets the token here. The place that gave it still knows it: end it in the settings of your account there too.

## Give a server your key

Some servers want a key and know no sign-in. The key stays in the kernel, and the file has only its name:

<!-- check: help it wants a key of yours -->
```bash
sisyphus key set tickets                                                  # asks for the key and shows nothing
sisyphus servers add tickets --address https://tickets.example.com/mcp --key tickets
sisyphus servers add tickets --address https://tickets.example.com/mcp --key tickets --header X-API-Key
```

<!-- check: parse -->
```json
{ "mcpServers": { "tickets": { "url": "https://tickets.example.com/mcp", "key": { "name": "tickets", "header": "X-API-Key" } } } }
```

- Without `header` the key goes as `Authorization: Bearer …`. A header with another meaning, such as `Host` or `Cookie`, takes no key.
- **The kernel adds the key to messages to exactly this address.** For each message it reads your file again. No run, no model, no file and no record
  has the key, and it is taken out of what the server answers.
- **You are asked first**, and the question names the key, the header and the address. Only a person can answer it. Another key, another header or
  another address is another question. A run that asks for something else than your file says sends nothing.
- **A key that was typed in the place of its name is not kept.** A word of twelve signs or more with a digit in it, or with sixteen letters and digits
  in a row, may be the key itself. It counts as a name when a key is stored under it, so give such a key its name first with `key set`. Without one the
  command writes nothing and does not repeat the word. In the file, twenty letters and digits in a row with a digit among them, or the groups of a UUID,
  are never a name. A shorter password without a digit looks like a name, and nobody can tell the two apart.
- When no key with this name is stored, you read that before anybody is asked and before anything is sent. When the server does not take it, you read
  that too, with the line that stores another one.
- **Only your own file can name a key.** A server of a project (`.mcp.json`) that names one is left out, and `servers` says so.
- A server has a key or a sign-in, and not both.
- The server gets the key, and what it does with it is its own matter. Give it one that can do no more than you need there.

**A program** gets a key in a variable of its environment, more than one with more than one `--key`:

<!-- check: help it wants a key of yours -->
```bash
sisyphus key set brave
sisyphus servers add search --key BRAVE_API_KEY=brave -- npx --prefix=/ -y brave-search-server@1.2.3
```

<!-- check: parse -->
```json
{ "mcpServers": { "search": { "command": "npx", "args": ["--prefix=/", "-y", "brave-search-server@1.2.3"], "keys": { "BRAVE_API_KEY": "brave" } } } }
```

- **The kernel starts this program**, after your yes to exactly this command, these variables and these keys. The question comes with each start, and no
  rule and no mode answers it. The run gets only what the program says, without the key in it.
- **What stays possible: the program can give the key to anybody.** It runs outside of the sandbox, as you, and the question says so. A package that `npx` or
  `uvx` fetches is as good as the people who made it, so name its exact version. Another program of yours can read the environment of this one.
- It starts in a folder of its own and not in your project. A program, a word of the command or a variable that leads into a project is refused, also as
  one folder of a list such as `PATH`, with `:`, `,` or `;` between its folders: a model could have written what lies there. A server that needs a key and your project cannot be used.
- It gets nothing else of your environment. `PATH`, `HOME`, `TMPDIR` and `LANG` are set by the kernel and take no key. A `PATH` of your own in `env` has
  only whole paths.
- It ends with the run, and when your file changes. What it has started ends with it, but not a program that has left its group on purpose.

## Give tasks to this program from another agent

`mcp serve` turns it around: another agent starts this program as an MCP server and gives it tasks in one project. It is off until you switch it on.

<!-- check: run -->
```bash
sisyphus flags set mcp.serve on
```

Then put the command into the MCP settings of that agent. Most of them read this form:

<!-- check: parse -->
```json
{ "mcpServers": { "sisyphus": { "command": "sisyphus", "args": ["mcp", "serve", "--root", "/path/to/project", "--mode", "worktree"] } } }
```

| Tool | What it does |
|---|---|
| `run_task` | begins a task with a goal in words, and gives its `task_id` at once. `folder`, `mode`, `max_cost_usd` and `max_minutes` are optional |
| `task_state` | `working`, `waits_for_person`, `lost` when its program is gone, or how it has ended. `wait_seconds` waits up to 50 seconds for a change |
| `task_answer` | the last words of a task that has ended, with its receipt: the checks, the tokens, the cost and the branch of a `worktree` |

- **A task is a run like yours**, with the same rules, limits, record and receipt. `sisyphus history` shows it, and it goes on when the other agent has
  gone. A task that names no mode is a `plan`, which changes nothing.
- **You say the most, and the other agent can choose less.** `--mode` is the most that a task may do, and `--max-tokens`, `--max-turns`, `--max-cost` and
  `--budget` count for all tasks of one start together. The time is for each. The other options are the ones of `run`: `--model`, `--prefer`, `--check`,
  `--local-only`, `--no-servers`.
- **One project.** A `folder` is one of this project, also behind a link, and then the task changes nothing outside of it. Every other place is refused
  with the same words as one that is not there.
- **Questions come to you**: in `sisyphus approve`, on the page or on your phone. The other agent hears only that a task waits for a person. The questions
  that only a terminal of the run itself can answer, such as one of a hook, are a no.
- **It hears of no other run.** A name of a run that it has not begun itself is refused, whether there is such a run or not.
- The words of its goal name no file with `@` and no text with `/`. A stored key is taken out of every answer.
- `--at-once N` lets up to 8 tasks work beside each other. In one folder that is possible only with `plan` and `worktree`.
- It listens nowhere: it speaks over the pipes of whoever has started it, and it ends with them.

## What does not work

- A key itself never stands in these files, because they are plain text: it is refused there. They have [its name](#give-a-server-your-key).
- A sign-in is for a server with an address. A program gets none.
- A program that gets a key does not see the project, and nobody can check what it does with the key.
- A task in the background, or in another program, keeps its servers as they were when it began.
- Without the shelf (`tools.deferral` off) a tool that is new since the beginning of a run counts from the next one on.
