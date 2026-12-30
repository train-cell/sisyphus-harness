# The final audit

It was done in two looks, both on 2026-12-29.

**The first look.** Two reviewers read the plan and used the program, each alone, before the last chunks came into `main`. Neither had written what they read, and neither
changed it. They tried it by hand with played models and real kernels in homes of their own, in Greek and in English, took rules away and looked whether a test noticed it, and read
rows of the trace against their tests by lot. They looked at `6f84e034e`, then at `4b7f58822`.

**The second look.** When the repairs were in, every finding was looked up again in the program, and the product was used from end to end on replay: terminal, run view,
Studio, phone, desktop, a played WhatsApp, and one change of itself with its way back. It began at `1c6114263` and ended at `373cda13d`.

**Beside them.** The same day others tried the program by hand, case after case, as a person types and presses. What they saw stands in `docs/VERIFICATION.md`; the worst of it is
[here too](#found-by-hand-the-same-day). Two more reviewers read and used the [nine chunks](#the-nine-chunks-that-the-first-look-left-out) to which neither of the first two came.

No reviewer called a finding CRITICAL. One was called serious, a branch with accepted work that was gone ([the nine chunks](#the-nine-chunks-that-the-first-look-left-out)). The findings are below, each with what became of it. A finding is closed by a repair with a test that was red
before, or by a decision with its reason. What is still open has a [section of its own](#what-is-still-open), and so has [what nobody has looked at](#what-nobody-has-looked-at).

## Seven that mattered most

| What was wrong | What is so now | Where |
| --- | --- | --- |
| A run whose tests failed ended as "succeeded" with exit code 0 in the usual mode, and so did one whose question nobody had answered | It has failed, in every mode, and a red check is no success in the kernel either. Whoever only asks hears nothing of a test that was red before. A task that nobody answered and that changed nothing ends with 3 and is called "not done" | D219, D290 · `2da4cf741` `77fc79d7b` `b443f3c79` `4124bed44` |
| In the usual mode a change of a file could be allowed only in the very terminal that ran the task. A task begun on the page could change nothing, and the question did not show the lines | The kernel makes the lines, keeps the question and takes the yes once, for exactly these bytes. The terminal, another terminal, the page and the phone can answer | D240 · `28e19b31b` `6d515a16d` `b2114c6e2` `6b12e7398` `e42cd354b` `626224c14` `2a9b9913d` `1bdbc2d7f` |
| A plugin that a person added never came into use | It gets a trial with money set aside, begun by the night or by `evolve prove`, and a last yes | D260 · `89457d98b` `346d13ec6` `b78120df5` |
| No person could make a job that waits for an event, so a webhook could start nothing | `cron add` reads "when `NAME` comes" in both languages, and `gateway hook` says which jobs wait | `383d6de78` `4228f947b` |
| In a new home a full window went on without a word, and the model was asked for one token | A full window is shortened by the rules in every profile, and a request without room for an answer is not sent | D227, D270 · `3cfdfbe91` `48d5dc3fc` |
| "Show me once" was built and connected to nothing | `learn show` | `d5b7ac553` `e34433c00` |
| After `sandbox open`, as the README says, every `git` command of a run failed | Git leaves the settings of the computer alone | `4b7f58822` |

## The rest of the first look

The names on the left are those of the two reviewers: `M1` and `L1` of the first one, `M-1` and `LOW-1` of the second one, `FG` a row of the trace that said `pass` and whose test did not
show it.

| Finding | What was wrong | What became of it |
| --- | --- | --- |
| M1 | The receipt said always that nothing can be taken back and that nobody had corrected anything | It says what the record says: D226 · `86fdc1dd5` `e2c193a2e` |
| M2 | After the installation of the README the page did not exist | The README builds it · `432a92f6d` |
| M3, M-3 | Work of a model on this computer was shown as $0 | It has "no price" · `840938e54`, and in the bar of a run on the page `3fd496beb` |
| M4 | A filter that hides too much was never proposed for repair | The person hears which switch hides it · `6808744d6` `306837745` |
| M5, LOW-9 | "Computer use" named a setting that does not exist | Not built, and said so: D232 · `7ab18444a` |
| M6, M-1 | A lesson that waits was seen nowhere, and the yes of a person waited for a quiet computer | `learn` lists them, and what a person has taught waits for nothing: D250 · `9a43bd28f` `6c8c6fcc9` |
| M7 | A row of the trace stood there twice | Repaired, and the tool that joins branches gives new numbers |
| M7a | A reminder was thrown away because the computer was busy | It is told late and never dropped: D231 |
| M8, M-22 | The first screen showed no plugins, jobs, lasting program or channel | It shows them · `85e62dcf4` |
| M9, M-5 | Three texts about the trial of a grown tool, and two answers | One answer, and it is shown: D260 · `89457d98b` `346d13ec6` `26550a10e` |
| M10 | A model server on this computer got as many requests at once as there are runs | One line for all runs of the computer, and a run says that it waits for its turn: D292, D303 · `e949e2e99` `51fc073a1` |
| M11 | Three similar questions of one answer were three questions | One question that shows each: D291 · `26b039d92` |
| M12 | A switch said "on for every model", and a careful profile held it back | `flags` names each model that does not get it, and why · `ca98aa11d` |
| M13, M-17, FG-3 | A test of the flag lab was red and its row said `pass` | Green, and the row is true · `1e89bf659` |
| M-2 | `learn "use pnpm, not npm"` refused its own example | It says why it is not taken, and names the way that works · `5833c6436` |
| M-4, L3 | The page listed exams of the harness as work of the person, and the last result of another project without its name | It lists what the person has asked for, with the project · `735fcc5f3` |
| M-6 | `cron add` waited for ever when nobody sat there | It ends with 3 at once · `ae867e550` |
| M-7, M-8, M-13 | The reader of times dropped words, and a reminder of the terminal reached nobody | Refused with a way on, and the proposal says where it will be told · `8b3b3745c` |
| M-9 | A question over WhatsApp in a project with a red test always "failed" | It is answered · `77fc79d7b` `b443f3c79` `3ba615725` |
| M-10 | Each such question left a copy and a branch for ever | A copy with nothing of its own goes: D300 · `6204d6e25` `9058fd643` |
| M-11 | `/screenshot` was only refused | Built, off until the owner allows it: D229 · `1424b36d1` |
| M-12, FG-5 | WhatsApp knew one project only | It knows those that the owner names: D228 · `6fc5c2005` |
| M-14 | The second half of the shadow mode for routes had no caller | The functions that drew a sample are gone. `models trial` counts how often the rules on trial would take another model: D302 · `a8078c764` |
| M-15 | The flag lab could not be started with the program | `evolve switches`: D261 · `a24b319f3` `72abfce1f` `094984a29` |
| M-16 | A search that finds nothing taught nothing | It proposes no rule, on purpose: D321 · `cc34c8a89` |
| M-18, L10 | A tool that was found "does not exist" when it was called by its name | It is called: D280 · `364e43a3b` `f8c79342d` |
| M-19, LOW-21 | A call that never began raised an alarm about unknown changes | No alarm: D281 · `f21bc59c6` `83cb40915` |
| M-20, LOW-24, LOW-30, LOW-31 | The page of the jobs did not say who paused a job | It says it · `e07c98fd4` |
| M-21, FG-8 | Missing abilities and proposals to clean up were told to nobody | They are told · `8e3f2a967` |
| L1 | Exit code 7 sent to `resume`, which refused | It names the way that works · `1c3c8d666` |
| L2 | The tokens at the beginning of a request had two values on one screen | One of them is called an upper bound · `1c3c8d666` |
| L2b, LOW-8 | A job was told in two languages, and a reminder that is over stayed "active" | One language, and "done" or "missed" · `514139b15` |
| L4, LOW-16, LOW-17 | Small things: a switch without effect that did not say so, dead code, a file from before the run that counted as changed by it, a command that could not be copied as it stood | `1c3c8d666` `2482c071d` `3fd496beb`. Two pages said that something was not built, and it is now: what the hooks said lately `783f63564` (D381), and a new measurement of the count of tokens `eb6ceda78` |
| L5 | `cat log \| sisyphus run "explain this"` dropped the pipe without a word | It says that nothing was read, and how it is read · `ac6886fc5` `181eca8fa` |
| L6, LOW-19 | The final report called finished cards "not run yet", and twelve rows of the trace had lost their last cell | The three scenarios name the tests that play them, and the rows are whole · `f94478439` |
| L7 | The plan names CodeMirror and Shiki for the editor of the page, and neither is there | Smaller parsers do it: D320 · `cc34c8a89` |
| L8 | After a question without an answer the advice did not hold in the usual mode | It names only what would have helped · `7c6e94915` |
| L9, LOW-7 | CONTRIBUTE.md and EVOLVE.md spoke of ways that were true once | `2d41037d4` |
| LOW-1 | `key set` ended at no signal | It ends · `ac6886fc5` `181eca8fa` |
| LOW-2 | The page of the phone took words at an address where they never count | It says which address the phone needs · `b49bb8245` |
| LOW-3 | English sentences of the kernel on Greek pages | `1c3c8d666`, and those of a question `767e5ee56` `c5b7761c8` |
| LOW-4 | WhatsApp "may answer for you" before any phone was paired | "allowed, but no phone is paired yet" · `aca6740cb` |
| LOW-5, LOW-6 | `/status` counted no model, and the guide promised a card for a lesson | `d8fc7b4e4` |
| LOW-10 | An address that does not exist answered in English and without a way back | `e2edce705` |
| LOW-11, LOW-15 | `plugin list`, `mcp list` and `setup` did not exist, and `grow` ended with 0 when it could not begin | They are there, and `grow` ends with 6 · `d57371a00` `4f5d807c8` |
| LOW-12, LOW-14 | No table of what works together, and data that stayed after `uninstall` could not be removed | The table is in [INSTALL.md](guides/INSTALL.md), and the two can go in either order · `b50c6ec4b` |
| LOW-13 | Signs of the line editor were written into a pipe | `2e882fed3` |
| LOW-18 | HANDOFF.md was behind the code | Its table is written by the landing itself. This page is the audit that was missing |
| LOW-20 | `places add` with a tag said "too short" | It asks for the digest · `854fd0ab5` |
| LOW-22, LOW-23 | Two sentences that were true once | `1af61ba6f` |
| LOW-25 | `/models` said no speed | It says that of the last call · `58a9e2151` |
| LOW-26 | No ready job and no persona to begin with came along | Three jobs and a persona, none in force before a yes: D283 · `d98e4b07f` |
| LOW-27 | No row named P5 of the plan | `8a920e14b` |
| LOW-28 | A failed check did not name the way on | `a84890258` |
| LOW-29 | A question at a plain terminal without its reason was noticed by no test | `20a58a3a9` |
| LOW-32 | The desktop app did not find the program that Homebrew has laid | `141550843` |
| FG-1 | The list of missing parts was typed by hand | It is counted · `b5584644f` |
| FG-2 | Nobody could bring the sample adapter into use | The whole way is a test: D260 · `cc34c8a89` |
| FG-4, FG-9 | The question about a file did not show the change | `c35cc8718` |
| FG-6 | No person could make the job that the row speaks of | `383d6de78` |
| FG-7 | Rows that were true once | D282 · `a605abb61` `cbd6f0b3e` |

## The second look

Everything here ran on replay: the model is played, everything else is the real program, with a kernel, a home and a project of its own each time. What was wrong was repaired
at once, with a test that was red before, or it stands in the next section.

| Where | What was typed and done | What was seen | What was wrong |
| --- | --- | --- | --- |
| Commands | About 30, in Greek and in English: a task that is allowed, one that nobody answers, one with a red test, a task with a pipe, `costs`, `history`, `explain last`, `inspect`, `plugin list`, `mcp list`, `setup`, `grow` with learning off, times such as "κάθε μέρα στις 8", "never at 9" and "χθες στις 8", `key set` that is stopped by a signal | The exit codes are those of the guide. A time that cannot be read is refused with its reason. Nothing waits for ever | A slip of the finger (`cost` for `costs`) got the whole help and no hint · `a0b42e71c` |
| Terminal | A task in Greek, its question, yes and no, `/status`, `/diff`, `/rewind`, a command that does not exist, an answer longer than the window, a window of 50 by 18, Escape, Ctrl-C twice, `kill -9` and a new start | The terminal is as it was before, also after Ctrl-C, and the new start names the task that was cut off | The closer look at a question put 60 lines of its record above the change that it is about · `6793b4da7` |
| Run view | Signing in, a task typed, its question beside the lines of the change, the answer from a terminal, the end | The page follows by itself. It says when no program has checked the result | "About $1.00 left" for a model that has no price, and a file from before the run that counted as changed during it · `3fd496beb`. A question was in English · `767e5ee56` `c5b7761c8` |
| Studio | 49 addresses in Greek, 1280 points wide: the first page and every page to which one of them links | No page is wider than the window, no link is dead, and the browser complains of nothing | The question again. What the doctor finds and what the shipped skills do is said in Greek there now: `e18fb327d` (D382), but for [three things](#what-is-still-open) |
| Phone | Pairing, a message, a long answer, a question with its lines, the first yes and the second one, the status, the voice page, a message without a network | Every button is large enough for a finger. A message that may not have arrived says so, and is not sent again by itself | "Check person: did not run" about what only a person can judge, and an empty list that did not say where a conversation begins · `ab16f9337` |
| Played WhatsApp | Free words, nine commands in Greek, a wrong one, a question with a wrong code and with the right one, "ναι" and a thumb alone, a yes before the account was paired and after it, a message and a yes of a stranger | A stranger hears nothing. A bare "ναι" decides nothing. A question that is older than the pairing is answered at the computer | **The second task of a chat wrote a file, and the chat said "nothing is changed"** · `373cda13d`. A plain question got four lines about a branch in which nothing was changed · `2d0488b55` |
| Desktop | The check of the app itself: a window that is never shown, with the real page | It signs in, refuses all 16 calls and all 12 ways to other programs, and says so when its server has ended. With a program that is not there it says that | Nothing. The window on a screen was not looked at |
| A change of itself | A setting proposed, looked at, accepted, watched, tried and in use, then taken back with `undo last`, and taken back a second time | The file in use is the new one, then the old one again, letter for letter. A second `undo` is refused. The word of the gate was set by hand here, because a whole trial has some two thousand attempts | `undo` said "Taken back" above its question, before any yes · `d090dc5e9` |
| A newer version | An installed 0.1.0 with a conversation, `upgrade` to 0.1.1, one more conversation, `rollback`, and `upgrade` again. Both are small archives made for this, not a release | `rollback` names what would be lost and waits for a yes. Then the old program works with the data of before, and the newer data are kept beside it | Nothing |

The worst of these is the one about WhatsApp. The answers were tested with the first task of a chat only, and the second one works in the copy of the first.

Whoever made this second look had written some of these parts before: the questions about a file on the page, on the phone and in another terminal, several keys of one provider
with their page, and the repairs of the last column. Another reader, who had written none of them, has since read each of these commits beside its row and its tests. They do what the plan and
the rows say, and no key and no word of a stranger gets where it should not. Six small things that were found so are repaired · `a3113aac6`. So is a seventh: `evolve go-on`
let the harness try changes again and asked nothing, also where no person sat. It wants a yes or `--yes` now, as its neighbours do · `8ca1aaf94`.

## Found by hand the same day

These are the worst of what came out of the cases that were tried by hand. A commit that is named here was made on a branch of its own. The state of each case, and of all the
smaller ones, is in `docs/VERIFICATION.md`, and that page counts when the two say different things.

| What was wrong | Repair |
| --- | --- |
| `memory forget NAME` typed a second time took another note away, whose name begins the same | `01278a0c0`: what takes something away wants the whole name |
| A stored key that a model writes by itself stood word for word in the terminal and in the record | `fae8b0be9` |
| `key set NAME KEY` was refused, and the refusal showed the key | `1e4ca59ab` `55676b590` |
| A task that waited with a question when the kernel was killed could never end after `resume` | `8557a78aa` |
| With a mistake in the file of the own rules every call was refused, and the task ended as "succeeded" | `fa09af09f` `5ec68d21d`: the person hears what is wrong with the file before anything goes to a model, and such a task is no success |
| An older kernel that still worked for the home stopped each task with a sentence for programmers, and `doctor` said that all is well | `4d97c9cf2`: both say what it is and when it ends |

## The nine chunks that the first look left out

Neither of the two reviewers of the first look came to these. Two others read them against the plan and used them, at `5b1d0dceb`, with debug kernels, homes of their own and
played models. They took 24 and 16 rules away in a copy; a test noticed 21 and 14 of them. Every chunk does what the plan asks, but for what stands in the last two columns.

| Chunk | What was tried | What was wrong and is repaired | What stays |
| --- | --- | --- | --- |
| M0.5 the evaluation | A Greek task judged four times (untouched, right, wrong, with a changed test), its self-test, sealed and private tasks from a new seed, a changed frozen file | Three files of `evals/contracts` were asked of nothing in the product · `8bc49817e` | No known public benchmark is among the tasks (D372) |
| M2.4 permissions and the automatic review | The review with yes, no, "ask" and two answers at once; `--until` with a bent test, with red tests and without git | A no of the review ended as "succeeded" with nothing done · D360 · `38342cdc8`. "Another model answers", also where it is the same one · `1274b02fa`. The second lock for words that may not leave this computer had no test · `9040dd009` | Nothing |
| M2.6 programs of others | The list, `external on` with and without a terminal, a part for a stand-in, an answer that nobody can read | No test noticed when the question before a start was no longer one for a person alone. Nothing could come of it, because the run of such a program has no reviewer · `a3047afb4` | A real `claude` or `codex` gets neither network nor sign-in in the sandbox, so it cannot finish a part |
| M2.8 the experiments | E1 and E4 in the short form, the same folder again, changed settings, a changed number | The page of the experiments spoke of a run with a real model as if there were a command for it · `1274b02fa` | Since then there is one, with a budget and a yes at the terminal: D385 · `a07fabe96`. Nobody has started it with a real model |
| M3.6 distillation | A Greek run up to the skill, a wrong digest, an unknown run, three distillations with this harness as the student | This harness as the student passed over the skill without a word, and 36 attempts proved nothing. The guide promised a gate that no command leads to · `e07ef893c`. A check had no test · `843c88842`. A student that could never start was tried 36 times, and any name went into the proposal as the teacher · `88b51ee13`. The proposal went nowhere by itself, and it waits in `learn` for a yes now · D390 · `a31f534b9` | Nothing |
| M5.3 changes of the code | A change while another was left, a patch with a file that is not its own, a yes too early, a good repair up to its trial | The guide of a change left out the own branch of the person, which is the way of the plan · `882b8eef8`. One state had two names · `45839b3bd` | Nothing |
| M5.4 what a plugin is worth | 100 days on the clock of the kernel, the list, a review, a plugin put away and brought back letter for letter | The head of its trace was old · `1274b02fa` | The money of a plugin is always unknown, also when prices are written down |
| M5.6 the count of tokens | 241 requests (the plain guess is wrong by half, what was learned by less than 1 %), a small window, another tokenizer behind the same name | `flags set … --model near/played` said yes, and no run read it · `d3daf0796` | The advice whether the learned count is worth it was wrong after the window of a model had changed; that is repaired · `c289a7a33`. How far the learned count is off is one number for all kinds of text, and the plan asks for one for each kind (D371) |
| M6.3 voice | Notes in Greek, a sound file in a task, nothing set up, a wrong setting, a yes and a second task by voice, the voice of macOS itself | A spoken "ναι" brought no card, and a spoken task did not say that it waits. A switch that went off did not count for a gateway at work · `c97e0c799`. The guide promised that a spoken request only reads until a yes; on WhatsApp it begins at once, as the plan says · `a1264e899`. A wrong `config/voice.json` was explained to nobody · `4945a7d64`. A spoken "ναι" while a `rollback` or a reminder waited went on as a task; now the person hears to type it · `a3047afb4`. The voice of macOS had no test · `45839b3bd` | No wake word and no Chatterbox (D370) |

One of them also found the worst thing of this part, outside of his chunks: a task in parts whose rest failed threw the branch away on which its accepted work stood. The commits were
there, and no text named them · `de2b3cec4`.

## Open cases that were repaired on 2026-12-30

They stood in the next section at first. Each has a test that was red before.

| What was wrong | What is so now |
| --- | --- |
| In an assignment zsh puts the path of a program behind a second `=` (`a==ls`, `a=b:=ls`), and the reader of commands took the word for plain letters | Such a word is not fixed, also behind `export` and its relatives. A random test asks the three real shells · `8e23b6635` |
| `s.md` and `ſ.md`, or `ß.md` and `ss.md`, are one file on the disk of a Mac, and the store took them for two | It takes two names for one exactly when the disk does. A test asks the disk about each letter · `7e49a0a23` |
| `models tokens` and `doctor` advised the learned count too rarely after the window of a model was changed | The window of the request nearest in time counts · `c289a7a33` |
| `crates/harness-kernel/src/rules.rs` had five rules that wait for chunks which are built. One of them was not kept: the kernel stored a route whose estimate had its low end above its high one | It refuses a new one and still reads an old one. A test names the file that keeps each rule · `7284da60b`, `03bcc0192` |
| `python -m pytest` without a file ended with 26 errors before the first test | It collects every test, and `scripts/check.sh` goes on as before · `9d4e3c431` |
| A command could stand hidden behind a `#`: the reader of commands took the rest of the line for a comment, and a shell started with a rare option (`bash +O interactive_comments -ic`, `zsh -is`) runs it. So the rest ran without the question that it needs. The sandbox let it neither into the network nor out of the project, but in the modes that may write it could change files of the project | A shell that is started with an option outside a short list of harmless ones is a doubt, and a doubt asks. A random test compares the reader with five real shells. Nobody has seen it used · `cd4dcf8bb` |
| When a plugin kit broke off, the person read a number and no reason, and an error whose detail was no text was passed over | The reason stands in one line, without keys and without the path of the home · `897e4b8de` |
| The page of the hooks did not show what they said lately | It shows the newest runs of each hook with their first lines. Stored keys are hidden, and what the harness tries for itself is left out · `783f63564` `5b5b9e705` |
| The page of the context could not begin a new measurement | One press measures every model, with its progress and its end · `eb6ceda78` |
| On the Greek pages of the settings `doctor` and the shipped skills spoke English | They speak Greek, but for the three things that are named below · `e18fb327d` |
| `context.model_summary` could be switched on and did nothing | The model of the run writes the summary behind the words of the person, which stay letter by letter. When it cannot, the rules write it. It is off at the beginning · `0c6a9048c` |
| The experiments E1 to E5 could be done with played models only | `eval experiment NAME --model` asks one of yours, after a budget and a yes at the terminal · `a07fabe96` |
| The money of a plugin was always "unknown" | Each task counts at the price of its own model. One price that nobody knows makes the sum unknown · `1b4b236e9` |
| A tool pack that the harness had grown could not be given to somebody else | `plugin bundle` makes an archive of it, also of an older one · `e12c93852` |
| A skill that the distillation had found lay in a folder | It waits in `learn` with its whole text, its origin and its proof, and goes into a project only after a yes · `a31f534b9` |
| A critic that is a model away from this computer read the words of the request behind a grown job, also when every run had kept them here | It reads such a job only when every run behind it allowed its provider. Otherwise a measured model here judges, or the trial waits and says why · `948c5e790` |
| After a task had changed something, the answer to the next plain question in the same chat showed that change again | Each task tells only what it has changed itself, on every surface · `e2a6ecf2f` |
| `models check` asked a provider with its first key only | It tries each stored key and names it as the list of keys does · `b1b2ff139` |
| The first program that kept its compiled code in a new home stayed after its answer, on a busy disk for 8 to 15 seconds and more | Another program writes the code, and nobody waits for it · `800886476` |

## What is still open

The open cases of the [nine chunks](#the-nine-chunks-that-the-first-look-left-out) and of `docs/VERIFICATION.md` belong here too. These are the ones of the two looks, and what the readers of the nine chunks and of the last night have found beside them. Those that were repaired later are [listed apart](#open-cases-that-were-repaired-on-2026-12-30).

None of the following loses work, and none of them allows something that needs a yes.

| What a person notices | Why it stays |
| --- | --- |
| On a Greek page three things of `doctor` are in English, marked so for a screen reader: the message of a check that broke, what the kernel says of a part in trouble, and why `config/network.json` cannot be read at all | The texts of the kernel are in Ring 0, and the others are messages of errors, which have no kind |
| A task whose only change was refused ends as "succeeded" where the person has said no, or a file was there already. The refusal stands in red above it, and the line says that only the person can judge it | A no is an answer, and no failure: they know of it (D360) |
| A key of a list that a run has passed over, because it was not stored, counts from the next run on when it is stored after that | The run asks for a missing key once. To ask again it would have to wake a run that waits for a limit, and say at each limit once more which key is not there. A key that is stored before the run needs it goes on in the same run |

### What the look at the whole plan found

On 2026-12-30 a third reviewer read the plan from its first line to its last and compared it with the program. They ran nothing, and in some sections they looked up only the sentences that seemed doubtful. They found
no work that is lost, nothing that is done without a yes that it needs, and no key that gets out. But these promises of the plan are not kept, or only in part. None of them was built since.

| What the plan says | What is so |
| --- | --- |
| After ten automatic changes, and at least once a month, the whole is compared with the last release (§10.4) | The changes stop there and wait for this comparison, and nothing begins it. A person has to start `python -m harness_evolve drift` by hand, with a file that they write themselves. Without it the harness improves itself for a month at most |
| What was measured of a model changes how the harness works with it (§8.1) | `bench model` proposes a profile, and no command brings its proof. So every run goes on with the careful one, or with a file of the person |
| What the harness may change by itself (table in H3) | Some numbers of the context, the words of some skills, lines of the prompt, some switches, new tool packs, offers of jobs, and its own code through a pull request. Not hooks, times of jobs, the search in the notes, rules of routing or profiles |
| Every surface tells the same (§14) | The page and the phone do not say that a model has answered a question in the place of the person, nor that another model has taken a task over. The terminal says both. The first one is off at the beginning |
| The person says how long the record is kept (Appendix A) | The times are fixed. `sessions archive` deletes nothing, and no command takes one conversation out of the record. Whoever wants that has to delete the whole home |
| A merged change of the program is watched for a while (§10.3) | Nothing watches it. The channel `preview` does not exist |
| A change in the middle of a conversation says what it costs (§7.3) | `/model` and `/effort` do. `/mode` does not, and it makes the server read everything again |
| Groups on WhatsApp can be opened one by one (§13) | They stay closed, and nobody but the owner can write to it |
| The measured limits hold (J1) | Those for runs and sandboxes do. Those for tests and scheduled jobs are only shown, and two scheduled jobs work at once |
| Whoever leaves a way of a conversation takes a short summary along (§7.6) | The next way hears nothing of the one that was left |
| Profiles of models are shared with others (§16.5) | There is no place for them |

## What nobody has looked at

- A real model, a real phone, a real WhatsApp account, a real editor, the login keychain, the window of the desktop app on a screen, a second Mac, Linux and Windows by hand. The rows
  of the trace that wait for a real thing say `pending-live`.
- A real program that hears or speaks: whisper.cpp, MLX-Whisper, Piper and Kokoro. Only the voice of macOS was tried itself; for the others a stand-in speaks.
- The experiments E1 to E5 with the program as it is now. Their stored results are of 2026-12-24, and the task of E1 that the reviewer ran again needed another number of tokens.
- A whole trial of a change with its two thousand attempts. Its parts have tests, and the pilots ran in the short form.
- What the terminal does with a played model that asks for a command which deletes files of the person. The permission system of the reviewer refused this look, and it was not done in
  another way. That such a command needs a yes is held by the tests of the kernel (`crates/harness-kernel/tests/trust_review.rs`).
- The first reviewer had to stop early, and neither of the first two compared every sentence of the plan with the program. A third one did that by [reading](#what-the-look-at-the-whole-plan-found). What a second reader has seen of the last gates stands in
  their own files, for example `docs/trace/gate-M8.md`.
