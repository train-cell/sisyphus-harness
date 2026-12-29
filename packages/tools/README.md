# @harness/tools

The tools of a run and the one way that every call of them takes (plan §7.2, §7.4). `RunTools` is the `ToolHost` and the
`ToolGate` of `@harness/runtime`.

<!-- check: reason a fragment of the package's own code, with names that come from the package; it does not run alone -->
```ts
const registry = new ToolRegistry();          // servers and plugins add their tools here first
const kernel = await KernelTools.connect({ appHome, run: grant.run });
const tools = new RunTools({ contract, kernel, registry, record: store, settings, approver, hooks });
await runTask(contract, {
  host: tools,
  gate: tools,
  store,
  steering: tools.steering(userWords),        // also says when a server has changed its tools
  systemPrompt: systemPrompt({ contract, deferred: tools.shelf.deferred(), skills }),
  ...
});
```

## The way of a call

Schema → hooks → kernel → what it would do → kernel again, right before it → the work within its limits → credentials taken
out → a short result. The runtime keeps the whole result behind an `evidence://` handle, and `read` opens it.

- A tool names the permission that it needs. One that names none is refused. Only `code` and `tool_search` have no rights at
  all: they can do nothing but call other tools, and each of those calls takes the whole way.
- Nothing is read for a call that the kernel refuses.
- A question of the kernel goes to the `approver`. Without one it is a refusal. A command, and whatever only a person may
  allow, needs an approval in the kernel too. After the answer the kernel is asked again, because its rules may have changed.
- `prepare` gets what the kernel was asked. An action is about that, and a path is never looked up again.
- A hook can refuse, ask, or change the arguments, which are checked again. It can never allow.

## Six direct tools

| Tool | What to know |
|---|---|
| `read` | Lines with numbers and the digest of the file, in pages. Also stored output behind a handle |
| `edit` | By anchors, by exact old text or as a patch, as the profile of the model says; without the code program by line numbers. A digest of another content writes nothing |
| `write` | A new file, or a whole one with its digest. The new version takes its place in one step and keeps the line ends |
| `bash` | One command in the sandbox of the kernel. Exit code and time come first |
| `code` | A script that calls the other tools. It has no file, network, module, timer or environment |
| `tool_search` | Finds, loads and calls the tools on the shelf. A definition is an answer, so the prefix stays as it is |

`code` and `tool_search` are there only when the flags `tools.code_mode` and `tools.deferral` are on for the model. Both are
off until a benefit is measured. Without deferral every tool is given in full.

A loaded tool is called through `tool_search` (or in a script): some providers take only calls of tools that the request
lists, and that list is part of the prefix. A model that calls it by its own name all the same gets it done: the call goes on as
the one of `tool_search`, and the conversation has it in that form. When the model has not seen the definition yet, it gets it as
the answer.

## Edits and questions about code

<!-- check: reason a fragment of the package's own code, with names that come from the package; it does not run alone -->
```ts
const code = await CodeIntel.connect({ appHome, run: grant.run, kernel });
registry.replace(CODE_SOURCE, code.tools);
new RunTools({ ..., editFormat: code.format(profile.settings.edit_format), watch: code.watch });
...
await code.close();
```

| Form | A place is |
|---|---|
| `anchored` | the short anchor that `read` shows before each line. It stays when other lines change, and one that no longer fits refuses the whole edit |
| `replace` | exact old text that stands in the file once, or as often as the edit says |
| `patch` | the unchanged lines of a unified diff. One that fits at another single place is applied there, and the answer says by how many lines it moved |

When the kernel's code program does not answer, `read` shows `#7` in place of an anchor, the number of the line, and `edit` takes it.

After each edit the answer names the errors and warnings that this edit caused, in the file and in up to five files that use it. What
was there before is left out. A server that is too slow, that breaks twice or that has been given up costs no edit: the answer says that
nothing is known. It also says how many more files use the changed one and were not looked at.

On the shelf are `code_search`, `code_impact`, `find_references` and `rename_symbol`. A rename writes all files or none: when the kernel
closes one of them nothing is written, and when one cannot be written the others get their old text again. Only a file that somebody
else changed in that moment keeps what it has, and the answer says so.

Language servers belong to the owner. They are named in `$APP_HOME/config/code.json`, start only in a folder that is trusted there, run
in the sandbox without a network and without the right to write, and end when nobody has asked for a while:

<!-- check: parse -->
```json
{
  "trusted": ["/path/to/project"],
  "servers": [
    { "language": "typescript", "argv": ["/path/to/tsc", "--lsp", "--stdio"], "tools": ["/path/to"], "idle_seconds": 300 }
  ]
}
```

`language` is `typescript`, `python`, `rust`, `cpp`, `ruby`, `kotlin`, `shell`, or the ending of the files. `code.missing()` says for
which languages there is no server and why, and whether there was one that ended too often.

## Calls inside a call

They are events of the run (`inside_call` with the effects before a change, `inside_result` after every call). Reads run side
by side, each change alone. A script that goes on calling after its last allowed call is ended. When nobody knows what became of a change, the script ends there and the runtime looks.
A change that its tool certainly did not begin (`effect: "none"`) is an error like any other, and the script goes on.

## Limits of this build

- The values of stored secrets are known only to the kernel, which takes them out of the output of commands. Files and
  servers are read here, and here credentials are found by their form.
- The kernel judges the real path of a file, and this process opens it afterwards. In between, a program that works in the
  project at the same time could change a folder. So the path of a file that is read is looked at again after it is open, and a
  file is written through its folder that is held open (`files/held-folder.ts`). A disk that gives its files no numbers, like some
  disks of other computers, has only the look before. On Linux the way through `/proc/self/fd` is written and was never run.
- Two changes of one file in this process wait for each other. Another program can still write in the moment between the look
  at the digest and the new name, and that change is then lost.
- The rules for paths look at names. A second name (hard link) of a protected file that the user made is read like any other
  file. A command in the sandbox can neither read it nor make such a name.
- The kernel holds approvals for commands only. A write that only a person may allow is therefore refused.

To see it over a real kernel: `node packages/tools/test/show-tools.ts`. The size of the prompt:
`node packages/tools/src/prompt-budget-cli.ts`.
