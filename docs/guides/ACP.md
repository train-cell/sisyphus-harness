# ACP: the server for editors

This guide covers the ACP server in `packages/acp` (plan H9). It says what the server does, what the tests show and how, and what is
open with its reason. The server is built and tested against the real kernel; it is not yet started by the program. The flag
`acp.enabled` (owner only, off by default) is not wired to it in this run.

## What it is

An ACP server speaks the Agent Client Protocol to an editor over `@agentclientprotocol/sdk` 2.16.1, pinned exactly. The package
was published on 2026-12-24, so it was older than the one-day minimum when it was pinned on 2026-12-26. Its licence is Apache-2.0,
it has no install scripts and no runtime dependencies. Its peer `zod` resolves to the repository's 4.6.7. Its optional peer
`@modelcontextprotocol/server` is not installed, and the server does not need it.

A session is a session of the kernel (`ledger.session_*`, surface `acp`). A prompt is a run of that session. A cancel ends the run
(`run.cancel`). The server does not run the model: the caller gives `start`, which makes the run and returns its grant, and `work`,
which does the model's turns with the approver of the prompt. Those two are the seam for the program's own worker; they are not
wired in this run.

## Sessions

- `session/new` takes an absolute folder. The folder counts by its real path, so a link is followed. It must be a folder inside a
  project root that the server was given. Anything else is refused: a relative path, a missing folder, a file, a folder outside the
  projects, and any `mcpServers`, which the server does not take.
- `session/load` takes a session that the kernel has with surface `acp` and the same folder. Another surface, another folder, or an
  unknown session is refused. Loading does not replay the earlier turns yet (open).
- A prompt to a session that this server has not opened is refused, even when the kernel has it.

## Prompts and streams

- A prompt carries text only. An image, audio, or a link to a resource is refused, as is an empty prompt or one of more than 64 KiB.
- One prompt runs at a time in a session. A second one is refused until the first ends.
- What the work says is sent to the editor as `session/update`: `agent_message_chunk`, `tool_call` and `tool_call_update`.
- The stop reason is `end_turn`, or `cancelled` when the prompt was cancelled.

## Approvals

A question that the kernel keeps becomes an approval of the kernel:

1. The server creates it with `trust.approval_create`, for the run and its lease.
2. The editor is asked with `session/request_permission`, with the options allow once and deny.
3. The answer is written to the kernel with `trust.approval_resolve`, through the owner's connection, with `decided_by_surface` set
   to `acp`. The command then runs on the kernel's own record.

A command that a rule of the owner allows is not asked of the editor. No other source gives a yes: not the model, not the output of a
tool, and not text in an answer. If the editor does not answer, or its answer is not an allow, the answer is no. A cancel leaves the
open question to the end of the run.

## Cancel

A cancel notification aborts the prompt. If the run has begun, the server asks the kernel to end it (`run.cancel`), and the prompt
answers `cancelled` only after that. If the run has not begun, the prompt ends when its start answers, and a run that begins late is
cancelled at once.

## Tests

- `packages/acp/test/acp-server.test.ts`: the server through the SDK over its in-process connection, with a small editor of ours and
  the real kernel. Eighteen refusals; sessions opened, loaded and streamed; Greek folder names; a cancel before the run begins, a
  cancel while the work runs; a second prompt while one runs; a model answer that tells the editor to approve gives no approval.
- `packages/acp/test/acp-kernel.test.ts`: approvals through the real kernel: an allow runs the command, a deny does not, a command a
  rule allows is not asked, each command is asked on its own, a Greek file name, a cancel while the editor is asked, and a kill of
  the kernel while the editor is asked (an allow that comes after it gives no yes).

The model is a stand-in in both files, because a paid model lies outside the repository. The kernel, the sessions, the runs, the
rules and the approvals are the real ones.

## Open

- The program does not start the server yet. The `start` and `work` of a prompt come from the program's worker, which is not wired to
  `packages/acp` in this run, and `acp.enabled` does not switch it on. Its reason: the worker is the CLI's run machinery, and wiring
  it belongs to the CLI row.
- `session/load` does not replay the earlier turns of the session.
- The kill test kills the kernel only. A kill of the process that runs the server is not tested.
- The browser is the next row (R17); its guide is `BROWSER.md`, not written yet.
