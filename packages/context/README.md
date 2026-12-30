# @harness/context

What a model gets to read (plan 7.3, H6). It asks no model and starts no tool by itself. The kernel, the counter, the state
of the project and the writer of summaries come in from outside.

| Part | What it does |
|---|---|
| `buildPrefix`, `Conversation` | Tools and prompt, then files of the project and notes, then messages that are only added. The prefix has a version and a SHA-256 |
| `Conversation.propose`, `apply` | A change of model, effort or tools says what it costs before it happens |
| `Notices`, `withNotices`, `readGit` | Date, git and changed files as messages, through the `steering` door of the runtime |
| `reserve`, `Room` | Room in the order rules, task, answer, how-to rules, evidence. What is left out is named. Something essential that does not fit is `NoRoomError` with choices |
| `KernelCounter`, `countText` | Counts that say `exact` or `estimated`, or that nobody can count |
| `withEvidence`, `KernelEvidence` | The lines of a long output that matter, and `evidence://<id>` for the rest. Another project gets nothing |
| `withReadCache` | A read that is still true is not made again |
| `compact`, `compactWhenFull` | The older messages become a summary, the ten pinned fields stay word for word, one handoff for each session and epoch |
| `followUp`, `languageAfter` | A short message keeps project, limits and language. A switch is a new contract, and what is not clear is asked |
| `maskLiterals`, `restoreLiterals` | Code, quotes, URLs, paths, flags, names and numbers survive a rewrite. A mark that is lost, doubled, changed, moved or written onto is an error. `order: "free"` allows another order, for example in a translation |

## A compaction

`compact(input, ports)` returns a new conversation or a rejection with a code. The old conversation is never touched, so it
goes on after a rejection, an error or a crash. A failure that is still open has to be in the summary with its code, its place
and its handle, else the summary is rejected. A model that writes a path, a number, a quote or a command which no message has
is rejected too. That a sentence says the opposite of the messages cannot be seen by rules, so the pinned fields stand
outside of the summary, and the first message says that they hold. After a crash call it again with the same messages: a handoff that was saved
is used, and no second one is written. Every compaction needs its own `turnIndex`, also after a rejection that was recorded
(`ERR_PINNED_LOST`).

`modelOrRules(complete)` is the writer behind `context.model_summary`. What the person said stands in front of the words of the
model, letter by letter and through one compaction after the other, as far as half of the summary has room for it. When the model
gives nothing that can be used, the rules write the summary, so a compaction never fails because of a model.

## Flags

All are off until a benefit is proven: `context.compaction`, `context.model_summary`, `context.evidence_lines`,
`context.kept_summary`, `context.read_cache`, `context.follow_up_rules`. With all of them off the context grows, the runtime cuts the middle out of
long outputs, and `compactWhenFull` makes room only when the window is full, by the rules. `Room.grow` over a full window is the error `ERR_CONTEXT_FULL`.

## Tests

`npx vitest run packages/context`. The kill tests need the kernel (`cargo build -p harness-kernel`).
