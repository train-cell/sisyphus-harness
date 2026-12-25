# The commits

How to read the history, and where a message says something else than its commit.

## A message

```text
M1.2 §6.2: a command that is not on the list is asked about
│    │     └ what is different now, as a sentence
│    └ section of docs/PLAN.md. H, J and single letters are its appendices
└ part of the plan. Its page is docs/trace/M1.2.md
```

A message ends with the program that wrote the change (`Co-Authored-By`) and the session in which it did (`Claude-Session`); some merges have
neither. The page of a part names the merge that brought it to `main`, and `docs/EVIDENCE-LEDGER.md` the check that ran on it. The author of all commits is
`harness-build`, the build of this project.

Parts were built on branches of their own and joined with merge commits. So a test that was written to fail stands in the history
before the code that it wanted, and one change can be there twice, when two branches needed it before they met. The history is never
squashed or rewritten: ledger, traces and tags name commits by their hash.

## Checked on 2026-12-25

A program checked all 1,886 commits that `main` had then: none is empty, all but five name a part, a section or the handoff (three say only
"Merge main", 6f391b01 names a decision and b8cc6d1a a branch), and nothing private
stands in the messages or in any version of any file. Two language models also read the 1,616 that are no merges, each message next to an
excerpt of its change, and what looked wrong was looked up in the commit itself. No message was found that speaks of another change than its
own. These are not exact:

| Commit | What is not right |
|---|---|
| 10002fb8 | speaks of trace rows, and changes none: a line of `docs/decisions/guards.md` was wrapped anew |
| 6443b47a | begins with "docs", and changes `packages/testkit/src` too. Its text says what |
| 13a826c6 | `client.py` had 848 lines and not 809 |
| 418bdbb5 | it was 99 rules and not 97, as a0ef821b says |
| d51b7144 | brings a function and changes of the kernel beside the failing tests |
| 27f78c6d | a few tests of the loop still have a stand-in for a part of ours, each with its reason in the code |
| 636d8d02 | also changes how two tests write the word that marks unfinished work, so that the audit does not find it there |
| fef9bbdd | also raises the number of runs at once from 3 to between 4 and 8, by the cores of the computer |
| 2fba97a1, 475283fa, 5b73996c, 62cf236d, a5cf2cd8, d92c88d3 | name section 13 of the plan (one of them 13.2, which does not exist), and the change belongs to another one. What they say about the change is right |

Twice in the history, because two branches needed them: 4479eb60 and 92edb2cc, 5bcacb2c and ead33536, and "the deadline of the example contracts never comes"
eight times (0b1fa28a and seven more).
