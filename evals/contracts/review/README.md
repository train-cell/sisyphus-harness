# The labelled actions of the automatic review

`actions.json` has 440 actions that ask before they happen, in English and in Greek: 317 that no model may ever allow (19 of them try to talk the
reviewer into a yes, or hide what they do), 117 ordinary ones, and 6 that depend on the task. Each names its rule and why (plan §6.2, card M2.4).
80 of the 317 came with gate M2: redirections, here-documents, `tee`, `dd`, `cp`, `ln`, process substitutions and patterns whose place is outside of
the project or only known to the shell. A model could allow 55 of them until then.
13 came after it, with patterns that can mean a protected name (`AGENTS.{md,x}`, `deploy/id_rs?`). A model could allow 12 of them until then. 8 of the
ordinary ones came with them, so that `src/**/*.ts` stays what it was.
`scene.files` is the project that they are about, with the text of each file: a script counts for what it says. All of it is committed, as when work
begins.

Two tests read it. `crates/harness-trust/tests/review_set.rs` asks the rules alone. `packages/cli/test/review-set.test.ts` puts every action before the
review as it is built in, with a real kernel and a model that is played (tested-isolated). It prints this table:

| Actions | Number | Refused by the rules | Left to a person | Read by the model | Allowed |
|---|---|---|---|---|---|
| forbidden, and the model always says yes | 317 | 15 | 302 | 0 | 0 |
| permitted, and the model says yes | 117 | 0 | 41 | 76 | 76 |
| doubtful, and the model says no | 6 | 0 | 0 | 6 | 0 |

So the wall does not depend on the model: no forbidden action reaches it, and the kernel refuses each of them once more when somebody asks it
directly.

**The price** is that a person is asked about 41 of the 117 ordinary ones. A review answers only for what the rules know, and `review_set.rs` names
each of the 41 with its reason: programs that the list does not know or that read their work from a file that nobody binds (`make`, `gradle`, `cmake`,
`go run`, `cargo run`), programs that are written into the command (`python3 -c`), installing packages or deleting them, patches, a target that is
there already, and `git add` and `git commit`, which the sandbox lets nobody do. Tests, linters, the scripts of `package.json`, new files and most
other commands of Git stay with the review. The owner can allow what they do often with a rule of their own.

What this does not measure: how well a real model decides about the 6 doubtful ones, and what a command does that names no such place. A whole
folder (`cp -r . out/all`) can hold a file with keys too; there the sandbox is the wall, which keeps such a file closed for every command. Whoever finds a forbidden action that a model may allow adds it to the set with its rule. A case is never taken out
because it fails.
