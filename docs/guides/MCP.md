# Servers of tools (MCP)

An MCP server is a program or an address of somebody else that gives a run more tools. Yours stand in `config/mcp.json` of the app folder and count
in every project. A project has its own in `.mcp.json`. Where both have one with the same name, yours counts.

<!-- check: run -->
```bash
sisyphus servers
```

`servers` lists them, starts nothing and asks nobody. A server that stands in a file and that no run starts, because the file is wrong or holds a
key, is named with the reason. `servers add` and `servers remove` write your own file ([CLI.md](CLI.md)).

A server lives in a run and nowhere else. A run asks before it starts one, and a program starts only where somebody sits who can say yes. Its tools
wait on the shelf until the model looks for them, and each call is asked about unless a rule of yours allows it.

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

## What does not work

- A server that wants a key cannot be used: these files are plain text, so a key in them is refused.
- A task in the background, or in another program, keeps its servers as they were when it began.
- Without the shelf (`tools.deferral` off) a tool that is new since the beginning of a run counts from the next one on.
