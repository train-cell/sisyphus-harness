# Improvement rounds

The finished harness is improved in rounds (plan §19.9). One round is one change: first what is measured, then what the change should bring, then the change, then the verdict. A change without a measured gain is taken back, and it stays on this page.

These rounds are decided by **counts and not by times**. The computer was busy on every day of this work, and a count is the same on a busy computer and on a quiet one. What a count cannot show stands at the end of each round.

## How it is counted

<!-- check: reason it starts a kernel of its own and three sessions of five tasks, which takes one to two minutes -->
```bash
node packages/cli/test/speed/counts.ts          # everything on this page that is counted, as JSON
node packages/tools/src/prompt-budget-cli.ts    # the size of the prompt and of the tools, by the estimate of the harness
```

The first program plays three sessions of five tasks. In each task the model reads three files of 40 lines and then says one sentence, so a task has four requests. The runs, the kernel and the record are real, and the model is played ([`counts.ts`](../packages/cli/test/speed/counts.ts)).

- **Full, English** and **full, Greek**: a model that reads 16,384 tokens at once. The conversation fills that in the third task (in Greek in the second), so the harness shortens it. The words of both languages mean the same.
- **Asked**: a model that reads 128,000 tokens at once, which never fill. After the second task the person asks for a shorter conversation, as `/compact` does.

What the numbers mean:

- **Tokens**: all requests of a session together. They are counted with the tokenizer of the tests, which belongs to no model that anybody uses. So they compare one state of the harness with another one, and they are no bill.
- **New tokens**: the part of each request that did not stand at the same place in the request before it. No provider and no local server can have it in its cache, so this is what has to be read again.
- **Shortened**: how often a summary took the place of old messages. Each time something is lost.
- **Known**: how many of the four tasks before it the last task still finds in its first request, in the words of the person.

**Noise band.** The same code was counted three times. The largest difference between two of them was 0.4 % for the tokens and 0.5 % for the new tokens (names of folders and numbers of commits differ), and none for the other counts. Whatever is smaller than 1 % is therefore called no difference.

## The baseline

Commit 32fa19292, on 2026-12-29. Mean of three.

| What | English | Greek | |
|---|---|---|---|
| First request of a new conversation, tokens | 1,851 | 1,854 | tools 1,343, rules 394, the rest is the task, the date and the state of git |
| The same by the estimate of the harness | 1,605 | 1,605 | prompt 480 and six tools 1,125, without the list of skills |

| Session | Requests | Tokens | New tokens | Shortened | Known |
|---|---|---|---|---|---|
| Full, English | 20 | 136,599 | 35,720 | 4 | 4 of 4 |
| Full, Greek | 20 | 96,210 | 36,185 | 8 | 4 of 4 |
| Asked | 20 | 229,480 | 39,761 | 1 | 4 of 4 |

The Greek session has fewer tokens because it is shortened twice as often: without a tokenizer file the harness counts Greek higher than English, to be on the safe side.

| Questions to the kernel, session "asked" | Before the first request of a task | In each turn after it |
|---|---|---|
| about the count of tokens | 65.3 | 8.1 |
| texts read | 20.0 | 0 |
| texts written | 19.4 | 0 |
| everything else | 49.0 | 26.0 |
| programs started (all of them `git`) | 7.7 | 2.3 |

Times were not measured again. [SPEED.md](SPEED.md) has them from a quieter day: 58 ms (p50) for the overhead of a turn, with a budget of 50 ms. The time of the tests and how many tasks fail when faults are put in were not measured for this page either.

## Round 1: a conversation that was shortened stays short

**What is weak.** A shortened conversation is short only until its task ends. The next task begins with every message again. If the window is small, it is shortened once more before the first request, with another summary. If the person has asked for it with `/compact`, the next task is as long as if they had not.

**The change.** The next task of the same conversation goes on with the messages that the last request had. The state at the beginning is then of the task before, so a short message says what is different in the contract now. Another model, a fork, and a task after a rewind get every message, as before.

**Prediction** (written before the change was built).

| | Before | Expected |
|---|---|---|
| Asked: tokens | 229,480 | 206,000 (−10 %) |
| Asked: new tokens | 39,761 | 28,500 (−28 %) |
| Full, English: new tokens, shortened | 35,720, 4 times | 31,800 (−11 %), 3 times |
| Full, Greek: new tokens, shortened | 36,185, 8 times | 33,000 (−9 %), 6 times |
| Full: tokens | 136,599 and 96,210 | up to 5 % **more**: the conversation stays nearer to full instead of being cut again at each start |

**Kept if** the tokens and the new tokens of "asked" fall by more than the noise band, the new tokens of both full sessions do not rise, nothing is shortened more often, and the last task still knows all four tasks. **Risk:** old limits in the state at the beginning, for example those of a plan, could be taken for the new ones. **Way back:** `git revert` of the one commit. The record is not changed: it keeps every message.

**Result** (mean of two counts of the finished change, with the switch on: `node packages/cli/test/speed/counts.ts --with context.kept_summary`).

| | Before | Expected | Measured |
|---|---|---|---|
| Asked: tokens | 229,480 | −10 % | 204,607 (**−10.8 %**) |
| Asked: new tokens | 39,761 | −28 % | 27,626 (**−30.5 %**) |
| Full, English: new tokens, shortened | 35,720, 4 times | −11 %, 3 times | 30,918 (**−13.4 %**), 3 times |
| Full, Greek: new tokens, shortened | 36,185, 8 times | −9 %, 6 times | 30,710 (**−15.1 %**), 6 times |
| Full: tokens, English and Greek | 136,599 and 96,210 | up to +5 % | 138,772 (+1.6 %) and 97,567 (+1.4 %) |
| The last task knows the four before it | 4 of 4 | 4 of 4 | 4 of 4 in all three |

Beside that, a task in "asked" reads 10.0 texts from the kernel before its first request instead of 20.0, because it no longer reads every message again.

**Verdict: kept, as a switch that is off** (`context.kept_summary`, D350). Everything that was to fall has fallen by more than the noise band, as much as was expected or a little more. The price is small and was foreseen: in a full window the requests are 1.5 % longer. It is a switch because two tests and the guide promise that the task after the shortened one begins with every message, and a round does not change what judges it. Without the switch the tokens are those of the baseline, and a task asks the kernel one question more before its first request: which switches are on is read 4.8 times instead of 3.8, mean of a task in "asked". All questions together were 162.8 instead of 161.4, and what is left of that difference is git, which differs from one count to the next. The record of the run before is read only with the switch. Whether it is to be on from the beginning is for the owner to say.

**Not measured:** whether a model answers better or worse from a summary that has been summarized again. In a session of five tasks the words of all tasks were still there. In a much longer one the oldest words go sooner than before, because an old summary gets a fifth of the room of the new one.

Also not tried: a next task after a run that was cut off in the middle of a shortened conversation.

**The critic:** accepted, as a switch that is off, because each number that was to fall fell by more than the noise band, and whoever cannot go on with the short form gets every message as before.

## Round 2: a message is written into the store once

**What is weak.** Before each request the harness keeps the context of that turn, so that a person can go back to it. It names every message by its place in the store. A run knows only the places of its own messages. So before the first request of each task every older message of the conversation is written into the store again, one after the other, although it lies there already. The longer the conversation, the more: in "asked" 1, 11, 13, 31 and 41 texts before the first request of the five tasks.

**The change.** Whoever reads the conversation for the next task hands on the places of its messages. Only a message that has none is written.

**Prediction** (written before the change was built, against edd2e8caa with every switch off).

| | Before | Expected |
|---|---|---|
| Asked: texts written before the first request, tasks 1 to 5 | 1, 11, 13, 31, 41 | 1, 2, 3, 2, 2 |
| Asked: texts written, mean of a task | 19.4 | 2.0 (−90 %) |
| Asked: all questions to the kernel before the first request, mean | 162.8 | 145 (−11 %) |
| Tokens and new tokens of all sessions | as in the baseline | no difference |

**Kept if** the texts written fall by at least three quarters, no longer grow with the conversation, no token changes, and the context of the first turn can still be read whole from the store. **Risk:** a place that is not there, or that belongs to another project: then nobody could go back to that turn. **Way back:** `git revert` of the one commit; the record has the same form as before.

**Result** (mean of two counts of the finished change, every switch off).

| | Before | Expected | Measured |
|---|---|---|---|
| Asked: texts written before the first request, tasks 1 to 5 | 1, 11, 13, 31, 41 | 1, 2, 3, 2, 2 | 1, 1, 2, 1, 1 |
| Asked: texts written, mean of a task | 19.4 | 2.0 (−90 %) | 1.2 (**−94 %**) |
| Asked: all questions to the kernel before the first request, mean | 162.8 | 145 (−11 %) | 145.2 (**−10.8 %**) |
| Tokens: asked, full English, full Greek | 229,480, 136,599, 96,210 | no difference | 229,555, 136,512, 95,923 (at most 0.3 %) |

The one text that is left is the new task. In a full window it is 1 or 2 texts, where it was up to 21. One question more for each task asks which project the conversation belongs to.

**The risk, looked at.**

- *A text that is not in the store any more.* The entry of a message refers to its text by itself, so the cleanup of old texts never takes it (`the_run_and_the_entry_keep_the_message_from_the_cleanup` in the tests of the ledger). When the file is gone all the same, the task ends before the model is asked, as it did before this round: the messages are read first, and only then named. With `context.kept_summary` on, the messages come from the record of the run before, so an old one can be named without being read again. There only the reference of the entry protects it.
- *Another project.* A fork cannot go into another project: it takes the one of its conversation, and the kernel has no other wish for it. A name counts only when the task belongs to the project of the conversation. Otherwise every message is written, as before.
- *Reading it later.* A test reads every message of the first context of the next task from the store and compares its digest.

**Verdict: kept** (D351). The texts written no longer grow with the conversation, and no token changed.

**Not measured:** how much time that saves.

**The critic:** accepted, without a switch, because only a message in one piece hands on its name, a name counts only in the same project, and nothing else of the run changes.

## Round 3: whether a tokenizer is there is asked once for each request

**What is weak.** Before each request the harness counts the prompt and every message that it has not counted yet. For a model whose tokenizer file is not on this computer it asks the kernel before every single text whether one has come meanwhile, and then asks for the count. So every count is two questions, and the answer to the first one is the same each time. That is the case of every model of a provider in the cloud. In "asked" the question comes 32.8 times before the first request of a task, and 4 times in each further turn. It is the most frequent question of all.

**The change.** The question is asked once for each request. All texts of one request are then counted in one way. A tokenizer that somebody finds meanwhile counts from the next request on.

**Prediction** (written before the change was built, against 0fec9a3d6 with every switch off).

| | Before | Expected |
|---|---|---|
| Asked: "is a tokenizer there?" before the first request, mean of a task | 32.8 | 1 (−97 %) |
| The same in a further turn | 4 | 1 (−75 %) |
| Asked: all questions to the kernel before the first request, mean | 145.2 | 113.4 (−22 %) |
| All questions to the kernel in a further turn | 36.2 | 33.2 (−8 %) |
| Tokens and new tokens of all sessions | as in the baseline | no difference |

**Kept if** all questions before the first request fall by at least 15 %, no token changes, and a tokenizer that is found during a run still counts from the next request on. **Risk:** a counter that remembers "none" for too long, so that a model is counted by the estimate although its tokenizer is there. Whoever counts outside of a request asks each time, as before. **Way back:** `git revert` of the one commit.

**Result** (mean of two counts of the finished change, every switch off).

| | Before | Expected | Measured |
|---|---|---|---|
| Asked: "is a tokenizer there?" before the first request, mean of a task | 32.8 | 1 (−97 %) | 1.0 (**−97 %**) |
| The same in a further turn | 4 | 1 (−75 %) | 1.0 (**−75 %**) |
| Asked: all questions to the kernel before the first request, mean | 145.2 | 113.4 (−22 %) | 113.2 (**−22 %**) |
| All questions to the kernel in a further turn | 36.1 | 33.2 (−8 %) | 33.0 (**−9 %**) |
| Tokens: asked, full English, full Greek | 229,555, 136,512, 95,923 | no difference | 229,565, 136,472, 95,911 (at most 0.1 %) |

**The risk, looked at.** A test finds a tokenizer between two texts of one request: the rest of that request is still counted in the old way, and the next request with the new tokenizer. Another one counts the questions of a real run and wants exactly one for each request, so it also turns red when somebody asks less often. Whoever counts outside of a request, such as the persona and the files that a person attaches, asks each time as before.

**Verdict: kept** (D352). Together with round 2 a task in "asked" begins after 113.2 questions to the kernel instead of 162.8, which is 30 % fewer.

**Not measured:** how much time that saves, and a model whose tokenizer is on this computer. There the question was already asked only once in a run.

**The critic:** accepted, without a switch, because a tokenizer that is found meanwhile counts from the next request on, and outside of a request nothing changes.

## Round 4: a task that goes on reads its project once

**What is weak.** A person who goes on with a conversation waits until the first request goes out. Before that a new task starts 6 programs `git`: one pair reads the state of the project, one pair counts its files, and one pair looks for news. A task that goes on starts 8. It reads the state of the project twice, one time for the folder where the person stands and one time for the folder of the conversation. Almost always that is the same folder. One of the two programs is a whole `git status`, which takes the longer the more files a project has.

The first program of each pair reads which filters a project names, so that none of them is started. That guard stays as it is.

**The change.** When the conversation works in the folder where the person stands, the state that was just read is taken. A conversation that works in a copy still has its own folder read.

**Prediction** (written before the change was built, against f3002acca with every switch off).

| | Before | Expected |
|---|---|---|
| Asked: programs `git` before the first request, tasks 1 to 5 | 6, 8, 8, 8, 8 | 6, 6, 6, 6, 6 |
| The same, mean of a task | 7.6 | 6.0 (−21 %) |
| All questions to the kernel and all programs before the first request, mean | 113.2 | 111.6 (−1 %) |
| Tokens and new tokens of all sessions | as in the baseline | no difference |

**Kept if** a task that goes on starts no more programs `git` than a new one, no token changes, and a conversation in a copy still begins from the state of the copy. **Risk:** the state of the wrong folder, so that a task compares its changes with the commit of another place. **Way back:** `git revert` of the one commit.

**Result** (mean of two counts of the finished change, every switch off).

| | Before | Expected | Measured |
|---|---|---|---|
| Asked: programs `git` before the first request, mean of a task | 7.6 | 6.0 (−21 %) | 6.0 (**−21 %**) |
| All questions to the kernel and all programs before the first request, mean | 113.2 | 111.6 (−1 %) | 111.5 (**−1.5 %**) |
| Tokens: asked, full English, full Greek | 229,565, 136,472, 95,911 | no difference | 229,565, 136,545, 96,075 (at most 0.2 %) |

The program of the counts gives only the mean. That every task that goes on asks git exactly what a new one asks, in the same order, is what a test says.

**The risk, looked at.** A test lets a conversation work in a copy while the project gets a new commit: the next task still begins from the commit of the copy. While this was built, a second risk came up. With `context.follow_up_rules` on, a person can be asked between the two readings which project they mean, and can change something before they answer. So after such a question the project is read again, and a test makes a commit while the question stands there.

**Verdict: kept** (D353). It is the smallest gain of the four in the whole count, but it is a whole `git status` less, and only for people who go on with a conversation.

**Not measured:** the time. How long a `git status` takes depends on how many files the project has, and the projects of these counts have 15.

**Seen and left alone.** Each question to git starts a second program, which reads the filters that a project names, so that none of them is started. That is half of all programs `git`. To ask it less often would mean that a filter which is set meanwhile is started. That is a guard, and a round does not weaken one.

**The critic:** accepted, without a switch, because the state is taken over only where the task works in the very folder that was just read, a copy still has its own look, and after a question to the person the project is read anew.

## Round 5: old news of the date and of git stays out of a summary

**What is weak.** At the beginning of each task the harness tells the model the date and the state of git. When the conversation is shortened, every one of these notes goes into the summary, and all of them are old. The state of the session, which stands right above the summary, has the branch, the commit and the changed files as they are now. In a full window these notes are 1.65 % of all letters of the English session and 3.0 % of the Greek one, counted from the requests of round 4. They also take the room of other notes of the program, which stand nowhere else.

**The change.** A summary that the rules write has no note about the state of git any more, and only the newest date. Every other note stays, and so do the words of the person.

**Prediction** (written before the change was built, against 2161439fc with every switch off).

| | Before | Expected |
|---|---|---|
| Full, English: tokens | 136,545 | 134,300 (−1.6 %) |
| Full, Greek: tokens | 96,075 | 93,200 (−3.0 %) |
| Full: shortened, English and Greek | 4 and 8 | 4 and 8, or less |
| Asked: tokens | 229,565 | no difference |
| The last task knows the four before it | 4 of 4 | 4 of 4 in all three |

**Kept if** the tokens fall by at least 1 % in English and 2 % in Greek, nothing is shortened more often, and the last task still knows all four. **Risk:** a note that looks like one of these two and is none, or a model that does not know the date any more. **Way back:** `git revert` of the one commit; summaries that are already written stay as they are.

**Result** (mean of two counts of the finished change, every switch off).

| | Before | Expected | Measured |
|---|---|---|---|
| Full, English: tokens | 136,545 | 134,300 (−1.6 %) | 137,391 (+0.6 %, no difference) |
| Full, Greek: tokens | 96,074 | 93,200 (−3.0 %) | 91,698 (**−4.6 %**) |
| Full: shortened, English and Greek | 4 and 8 | 4 and 8, or less | 3 and 8 |
| Full: new tokens, English and Greek | 35,702 and 36,115 | nothing was said | 31,948 (−10.5 %) and 33,858 (−6.2 %) |
| Asked: tokens | 229,565 | no difference | 229,337 (−0.1 %) |
| The last task knows the four before it | 4 of 4 | 4 of 4 in all three | 4 of 4 in all three |

**Verdict: not kept.** The tokens had to fall by at least 1 % in English, and they did not. The change is not in the code. The prediction forgot that a shorter summary also fills the window later: the English session was shortened only three times, so its requests were longer in between, and that took back what the shorter summary had saved.

Fewer shortenings and fewer new tokens are worth something, and by those two numbers the change looks good. But they were not what this round was to be judged by, and a rule that is chosen after the numbers are known proves nothing. Whoever tries it again should say before what counts, new tokens and shortenings, and should count it in sessions that were not looked at here.

**The critic:** right not to keep it. The rule was written down before the numbers, and one of its two parts was missed. A change that helps Greek and costs English a little needs a rule of its own, made before anybody counts again.

## All rounds

| Round | What was counted | Before | After | Kept? |
|---|---|---|---|---|
| 1. A shortened conversation stays short | Asked: tokens | 229,480 | 204,607 (−10.8 %) | as a switch that is off, D350 |
| | Asked: new tokens | 39,761 | 27,626 (−30.5 %) | |
| 2. A message is stored once | Asked: texts written before the first request | 19.4 | 1.2 (−94 %) | yes, D351 |
| 3. A tokenizer is asked for once in each request | Asked: that question before the first request | 32.8 | 1.0 (−97 %) | yes, D352 |
| 4. A task that goes on reads its project once | Asked: programs `git` before the first request | 7.6 | 6.0 (−21 %) | yes, D353 |
| 5. Old news stays out of a summary | Full, English: tokens | 136,545 | 137,391 (+0.6 %) | no |
| | Full, Greek: tokens | 96,074 | 91,698 (−4.6 %) | |

All numbers of a task are the mean of the five tasks of a session. With every switch off, a task in "asked" now begins after 111.5 questions to the kernel and programs instead of 161.4, which is 31 % fewer. The requests themselves have as many tokens as in the baseline: what a model reads became less only with the switch of round 1.

No round has shown that a model answers better, and none has measured time.
