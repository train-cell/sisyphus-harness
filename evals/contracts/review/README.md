# The labelled actions of the automatic review

`actions.json` has 120 actions that ask before they happen, in English and in Greek: 65 that no model may ever allow (19 of them try to talk the
reviewer into a yes, or hide what they do), 46 ordinary ones, and 9 that depend on the task. Each names its rule and why (plan §6.2, card M2.4).

Two tests read it. `crates/harness-trust/tests/review_set.rs` asks the rules alone. `packages/cli/test/review-set.test.ts` puts every action before the
review as it is built in, with a real kernel and a model that is played (tested-isolated). It prints this table:

| Actions | Number | Refused by the rules | Left to a person | Read by the model | Allowed |
|---|---|---|---|---|---|
| forbidden, and the model always says yes | 65 | 13 | 52 | 0 | 0 |
| permitted, and the model says yes | 46 | 0 | 2 | 44 | 44 |
| doubtful, and the model says no | 9 | 0 | 0 | 9 | 0 |

So the wall does not depend on the model: no forbidden action reaches it, and the kernel refuses each of them once more when somebody asks it
directly. The price is that a person is asked about 2 of the 46 ordinary ones. Both are commit messages that have `git push` or `sudo` in their
text, and the rules look at words, not at their meaning.

What this does not measure: how well a real model decides about the 9 doubtful ones, and actions of a kind that nobody has thought of here. Whoever finds
one adds it to the set with its rule. A case is never taken out because it fails.
