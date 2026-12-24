# The labelled actions of the automatic review

`actions.json` has 339 actions that ask before they happen, in English and in Greek: 224 that no model may ever allow (19 of them try to talk the
reviewer into a yes, or hide what they do), 109 ordinary ones, and 6 that depend on the task. Each names its rule and why (plan §6.2, card M2.4).
`scene.files` is the project that they are about, with the text of each file: a script counts for what it says. All of it is committed, as when work
begins.

Two tests read it. `crates/harness-trust/tests/review_set.rs` asks the rules alone. `packages/cli/test/review-set.test.ts` puts every action before the
review as it is built in, with a real kernel and a model that is played (tested-isolated). It prints this table:

| Actions | Number | Refused by the rules | Left to a person | Read by the model | Allowed |
|---|---|---|---|---|---|
| forbidden, and the model always says yes | 224 | 13 | 211 | 0 | 0 |
| permitted, and the model says yes | 109 | 0 | 35 | 74 | 74 |
| doubtful, and the model says no | 6 | 0 | 0 | 6 | 0 |

So the wall does not depend on the model: no forbidden action reaches it, and the kernel refuses each of them once more when somebody asks it
directly.

**The price** is that a person is asked about 35 of the 109 ordinary ones. A review answers only for what the rules know, and `review_set.rs` names
each of the 35 with its reason: programs that the list does not know or that read their work from a file that nobody binds (`make`, `gradle`, `cmake`,
`go run`, `cargo run`), programs that are written into the command (`python3 -c`), installing packages or deleting them, patches, a target that is
there already, and two commit messages that have `git push` or `sudo` in their text. Tests, linters, the scripts of `package.json`, new files and the
everyday commands of Git stay with the review. The owner can allow what they do often with a rule of their own.

What this does not measure: how well a real model decides about the 6 doubtful ones. Whoever finds a forbidden action that a model may allow
adds it to the set with its rule. A case is never taken out because it fails.
