# @harness/mcp

MCP servers as tools on the shelf of `@harness/tools` (plan H4): programs over stdio, and servers over Streamable HTTP. The
protocol itself comes from `@earendil-works/pi-mcp`.

```ts
const servers = new McpServers({ servers: settings, contract, kernel, approver, registry, homes });
await servers.start(signal);                  // before `new RunTools`, so that the shelf is full when the run begins
...
await servers.close();                        // says for each program whether it has ended
```

- **Rights come from the user and the kernel.** The kernel is asked before a server starts and before each call: about its
  command, or about its host and port. Every tool counts as a change unless the settings name it in `readsOnly`. What a
  server says about itself (`readOnlyHint`, descriptions, instructions, results) is shown as text and decides nothing.
- **Checked before use:** the schema of each tool, its name, the size of the list, of messages and of results. A tool that
  does not pass is named in `status()`, and the others work.
- **Deadlines and cancel.** After a deadline or a cancel the server gets `notifications/cancelled`. A program is then ended,
  and the call is over only when nobody of its process group is left. It starts again with the next call, at most
  three times without a good answer in between.
- **A timeout is no proof.** A change without an answer is `unknown`. The runtime looks, and a person decides. No request is
  sent twice.
- **A server that floods** or sends what nobody can read is stopped, and the call says why.
- **Clean start.** A program gets `PATH`, `LANG`, and a home and a temporary folder of its own. Settings with a credential in
  the environment or in a header are refused, because they would be stored as plain text.
- **New tools** of a running server go on the shelf. The conversation gets one line with their names.

## Limits of this build

- **A program runs outside the sandbox.** The kernel can start one command and wait for its end; it cannot hold a program that
  talks. So a server has the rights of the user, and the yes to its start says exactly that.
- A program that moves a helper into a session of its own takes it out of the group, and nobody sees that helper any more. The
  same holds when this process is killed with SIGKILL and the server does not end when its input closes.
- No sign-in (OAuth), no sampling, no elicitation, no resources and prompts.
