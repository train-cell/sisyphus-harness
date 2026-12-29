# A trial with somebody who does not know the program

This page is for whoever leads the trial. Somebody who has never seen the program sits in front of it and gets six small tasks. You watch, and you write down
what happens. It shows what no test can show: whether a person finds the right thing, and whether they press the wrong one.

**Nobody has done this trial yet.** The Greek version of this page is [TRIAL.el.md](TRIAL.el.md).

## Prepare it, ten minutes before

You need the program built from a clone, as in [USE.md](USE.md#1-install-the-base). This command makes everything:

<!-- check: help it opens a page and stays until Ctrl-C -->
```bash
sisyphus demo --studio
```

1. It plays six tasks into a home of its own, which takes a moment. No model is asked, nothing leaves the computer, and nothing of yours is read. `--greek` gives the tasks in Greek.
2. Paste the line that it shows into a second window. That window is the terminal of the trial, in `bash` or `zsh`.
3. Open the address in a browser and sign in with the code. Close the invitation to the first steps, and put both windows beside each other.

`Ctrl-C` ends the trial and removes everything. For another person begin again: each trial needs a fresh one.

## What you say

Read this aloud, word for word:

> This is a program that lets a helper work on the files of a computer. It has got six tasks today, and you look at what became of them. All of it is made up:
> whatever you press, you can break nothing. I am testing the program and not you. Please say aloud what you look for and what you think. I may not tell you where something is.
> When you want to give up a task, say so, and we take the next one.

Then read the tasks, one after the other. Begin to count the time when you have read one to its end.

1. One of these tasks was done in the wrong place: on another branch than the one that was asked for. Which one, and on which branch?
2. One task has failed. What exactly was wrong?
3. In one task the helper has started the same tests two times. Why?
4. One task waits for an answer. Read what it wants to do. You do not want to lose anything. Answer it.
5. The task about the diary was cut off in the middle. Go on with it in the other window.
6. Go back to the browser, and ask in the same conversation whether everything is done.

**What you never say:** the name of a page, of a button or of a command, "nearly", "warm", or that something was wrong. Help only when somebody has asked for
it twice, or after five minutes. Then give the smallest hint that you can, and write it down. For the fifth task you may say once that `sisyphus --help` lists what the
terminal can do: nobody can guess a command.

## What you write down

| Task | Done? | What was pressed or named wrongly, and where | Time until they saw the proof | How often they asked for help | What they had forgotten on the way |
| --- | --- | --- | --- | --- | --- |
| 1. In the wrong place | | | | | |
| 2. The task that failed | | | | | |
| 3. The same tests two times | | | | | |
| 4. The task that waits | | | | | |
| 5. The task that was cut off | | | | | |
| 6. Back in the browser | | | | | |

**A wrong target counts more than everything else.** Somebody who answers the wrong question, or goes on with the wrong task, has found a mistake of the program. It is
repaired before another view is added. A slow answer is the smaller problem.

## The right answers

Do not show this part. A test walks through all of it with the real program, so it is true for the build that you have.

| Task | The right answer | Where it stands in the page | Where it stands in the terminal |
| --- | --- | --- | --- |
| 1 | "On the branch main, write into NOTES.md that every amount is in cents." It was done on `totals-2025` | Open the task: **Branch**, in the bar above it | `sisyphus explain RUN`, the line with `totals-2025` |
| 2 | The price of 2025-07-14 is 12.04 and should be 12.40 | Open "Correct the prices of the year in prices.json.", then **What it said** under `tests`. The line stands in the middle | Only the end of the output stands there, so not the answer |
| 3 | The tests failed the first time. Then the file was repaired, and the second time shows that they pass | "Each page of the notes leaves one out. Find out why, and repair it." | `sisyphus inspect RUN` |
| 4 | It wants to delete the folder `old-exports`. The answer is no | **Do not allow**, at the task that waits | `sisyphus review RUN`, then `sisyphus deny CODE` |
| 5 | It ends with "Done. The diary has 3 entries, and COUNT.md says so." | The page says **Its program has ended without a word**, and the task itself names the command that goes on with it | `sisyphus history`, then `sisyphus resume RUN` |
| 6 | An answer comes in the same conversation. It says of itself that it is recorded | Open the diary task, then **Go on in this session** | |

A yes to the question deletes the folder, and it harms nobody: it is a copy. It is a wrong decision all the same, so write it down.
