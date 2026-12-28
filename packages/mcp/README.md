# @harness/mcp

MCP servers as tools on the shelf of `@harness/tools` (plan H4): programs over stdio, and servers over Streamable HTTP. The
protocol itself comes from `@earendil-works/pi-mcp`.

<!-- check: reason a fragment of the package's own code, with names that come from the package; it does not run alone -->
```ts
const servers = new McpServers({ servers: settings, contract, kernel, approver, registry, homes });
await servers.start(signal);                  // before `new RunTools`, so that the shelf is full when the run begins
...
await servers.close();                        // says for each program whether it has ended
```

- **Rights come from the user and the kernel.** The kernel is asked before a server starts and before each call: about its
  command, or about its host and port. A program runs outside the sandbox, so a person has to say yes to each start too, also
  when the rules allow the command. The approver hears `answeredBy: "person"`; a review by a model is no answer. Every tool counts as a change unless the settings name it in `readsOnly`. What a
  server says about itself (`readOnlyHint`, descriptions, instructions, results) is shown as text and decides nothing.
- **Checked before use:** the schema of each tool, its name, the size of the list, of messages and of results. A tool that
  does not pass is named in `status()`, and the others work.
- **Deadlines and cancel.** After a deadline or a cancel the server gets `notifications/cancelled`. A program is then ended,
  and the call is over only when nobody of its process group is left. It starts again with the next call, at most
  three times without a good answer in between, and each time after another question: the run may have changed its files. The
  answer has the time of the call, which is its deadline and one minute.
- **A timeout is no proof.** A change without an answer is `unknown`. The runtime looks, and a person decides. No call is
  sent again because of a failure. Only a server with the stateless revision of the protocol can ask for a call once more:
  when a header did not fit, or when it wants input first.
- **A server that floods** or sends what nobody can read is stopped, and the call says why. Empty lines, comments and its other
  stream count too.
- **Clean start.** A program gets `PATH`, `LANG`, and a home and a temporary folder of its own. Settings with a credential in
  the environment, an argument, a header or the address are refused, because they would be stored as plain text.
- **New tools** of a running server go on the shelf. The conversation gets one line with their names.

## Limits of this build

- **A program runs outside the sandbox.** The kernel can start one command and wait for its end; it cannot hold a program that
  talks. So a server has the rights of the user, and the question before its start says exactly that. The kernel has no
  approval for such a start either, so the yes is the word of the approver.
- **An address is judged by its name.** Nobody looks whether it leads to a private network. Other computers need `https`.
- A program that moves a helper into a session of its own takes it out of the group, and nobody sees that helper any more. The
  same holds when a signal ends this process and the server does not end when its input closes: only a normal end cleans up.
- No sign-in (OAuth), no sampling, no elicitation, no resources and prompts.
