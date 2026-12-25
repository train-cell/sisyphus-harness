# The commits

How to read the history, and where a message says something else than its commit.

## A message

```text
M1.2 §6.2: a command that is not on the list is asked about
│    │     └ what is different now, as a sentence
│    └ section of docs/PLAN.md. H, J and single letters are its appendices
└ part of the plan. Its page is docs/trace/M1.2.md
```

The page of a part names the merge that brought it to `main`, and `docs/EVIDENCE-LEDGER.md` the check that ran on it. Author and committer of all
commits is the owner of the project, with their account at GitHub (D66).

Parts were built on branches of their own and joined with merge commits. So a test that was written to fail stands in the history
before the code that it wanted, and one change can be there twice, when two branches needed it before they met. The history is not
squashed or rewritten, because ledger, traces and tags name commits by their hash. It was done once, on 2026-12-25: every commit got the owner as its
author, and two closing lines about tools left the messages. No file of any commit changed, and no date. All hashes here are the new ones.

## Checked on 2026-12-25

A program checked all 1,886 commits that `main` had then: none is empty, all but five name a part, a section or the handoff (three say only
"Merge main", 2f5dd8f1 names a decision and 9192e3bf a branch), and nothing private
stands in the messages or in any version of any file. Two language models also read the 1,616 that are no merges, each message next to an
excerpt of its change, and what looked wrong was looked up in the commit itself. No message was found that speaks of another change than its
own. These are not exact:

| Commit | What is not right |
|---|---|
| 6c8d3c13 | speaks of trace rows, and changes none: a line of `docs/decisions/guards.md` was wrapped anew |
| 9456bef2 | begins with "docs", and changes `packages/testkit/src` too. Its text says what |
| 3deb1e68 | `client.py` had 848 lines and not 809 |
| 3befcf8b | it was 99 rules and not 97, as f23b3cfe says |
| cf54f70d | brings a function and changes of the kernel beside the failing tests |
| 34f5262e | a few tests of the loop still have a stand-in for a part of ours, each with its reason in the code |
| 2c80b546 | also changes how two tests write the word that marks unfinished work, so that the audit does not find it there |
| 8f8facc9 | also raises the number of runs at once from 3 to between 4 and 8, by the cores of the computer |
| 1280a7e7, 47fedf67, 1ba94754, 0d0a1544, d5c2ffda, 53c28c17 | name section 13 of the plan (one of them 13.2, which does not exist), and the change belongs to another one. What they say about the change is right |

Twice in the history, because two branches needed them: 6045d5d5 and 4eddd782, 360d8e16 and a00d87c7, and "the deadline of the example contracts never comes"
eight times (293a9668 and seven more).
