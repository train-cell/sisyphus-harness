# When the harness changes its own program

Most of what the harness learns is a part of its store: a skill, a rule, a setting, a plugin. Sometimes the program itself is wrong. This
guide says how the harness then writes a repair of its own code, who judges it, and what you get (plan §10.8, Appendix H10 "Core change
review"). It says what the program does today, and what does not work yet stands at the end.

**Nothing here changes the program that you use.** The result is a folder with a patch. You merge it, or you delete the folder.

## The way of a change

<!-- check: reason it needs a case that was found, a model, and the two files that a person writes -->
```sh
export APP_HOME="$HOME/.sisyphus"      # or the home that you have named yourself
sisyphus evolve                        # starts the kernel of that home, and it stays for half an hour
source scripts/env.sh                  # in the folder of the checkout, and only now: this names a kernel for tests
.venv/bin/python -m harness_evolve cases  --app-home "$APP_HOME"
.venv/bin/python -m harness_evolve core   --app-home "$APP_HOME" --case CASE --arm arm.json \
    --path packages/context/src/slots --author author.json
.venv/bin/python -m harness_evolve prove  --app-home "$APP_HOME" --candidate CANDIDATE --arm arm.json --critic critic.json
.venv/bin/python -m harness_evolve bundle --app-home "$APP_HOME" --candidate CANDIDATE
```

1. **Something smaller first.** As long as a setting, a skill or a rule for this weakness has not been tried, `core` answers `covered` and
   names it.
2. **A folder of its own.** The author gets the last commit in a new folder among the temporary files, without its history, without the tasks
   that will measure the change, and without a key in it. Your work that is in no commit is not there either, so `core` asks nobody (`held`)
   as long as one of the files that it is about has such work. The program that you name as the author has the environment of the command, like
   every program that you start. It is told what goes wrong in numbers, which files it is about, who uses them and which tests know
   them. No sentence of a person or of a model stands in the order.
3. **Tests first.** The author writes new tests and nothing else. They are started on the old code, and at least one has to fail there in an
   assertion. At least ten say what the code refuses or never does. The order says what no test can do behind the wall of the judge, and what works there instead.
4. **The smallest change.** Only the named files may change, with new ones beside them: at most 5 files and 400 lines. No test that was there
   may change.
5. **What only you change stays.** After each step the kernel is asked about every file. One file of the protected list
   (`policy/ring0.toml`) ends the whole change, and nothing is left of it but the entry in the record.
6. **The judge.** `promotion.check_part` starts it, and `prove` asks for it before the first comparison. See below.
7. **The comparison.** The old and the new program stand side by side as two whole checkouts and do the same tasks. The gate decides by the
   rules in [PROMOTION.md](PROMOTION.md), and a critic reads the change before that. New files and new addresses count as no new right here,
   because all code of the program has the rights of the program. They stand in the report, so you see them before you merge.
8. **The bundle.** Only after the gate has accepted: `$APP_HOME/store/prs/<candidate>/`.
9. **You.** `evolve approve CANDIDATE` says yes to exactly this version, and changes nothing in the program. Then `overlay take CANDIDATE` puts it on your own branch
   ([OVERLAY.md](OVERLAY.md)), where it stays under the next releases, or you merge the patch yourself. `rollout` finds
   its files in the checkout of the kernel and writes down that the change is in use. `evolve reject CANDIDATE` says no
   to a change that waits for you, and earlier: nobody has tried it yet, its trial is at work, or the gate has just accepted it.
   A paired phone that acts for you can say no to a change that waits for you, with a reason, and that is all. It cannot say yes to a change of
   the program, and it cannot take one back (decision [D67](../DECISIONS.md)). A no gives nobody a right.

What you do in the code decides, and the record follows it:

| In the checkout stands | What the record says after `rollout` |
| --- | --- |
| the old code | the change waits for you: for your yes, or for the merge (`ERR_OWNER_MERGES`) |
| the change, and you have said yes | it is in use |
| something else, for example your own better version | undecided, because nobody has measured that. The same weakness may be tried again |

To take a merged change back, use `git revert` first and `undo CANDIDATE` after it. `undo` refuses as long as the change is in the code, also when you have
merged it and `rollout` has not seen that yet. It refuses too when its files are something else by now, because then nobody can say whether the change is still in them. A merged change is
no part of the last good state, because the store never had it: `restore` does not touch your code.

The author needs a model of level 2 (`bench model` measures it). `author.json` names the program that writes, the exact model behind it and
the most that both steps together may use:

<!-- check: parse -->
```json
{
  "command": [".venv/bin/python", "-m", "harness_evolve.core.by_harness", "--app-home", "/path/to/home", "--model", "PROVIDER/MODEL"],
  "provider_id": "PROVIDER", "model_id": "MODEL", "version": "rev-1", "quantization": "Q8",
  "most_tokens": 2000000, "most_usd": 5.0
}
```

`harness_evolve.core.by_harness` is the harness itself: it gives the order to `run`, with the tools, the limits and the sandbox of a run that
nobody watches. What would need your yes is refused. After a stop the same command goes on, and an answer that is there already is not asked for again.

`arm.json` is an arm of the arena ([ARENA.md](ARENA.md)). `{part}` in its command is the checkout with one of the two versions.

## What the judge looks at

The kernel starts it, from its own installation and with the files from its own store. Whoever asks names a candidate and cannot send a
result. The judge works on copies, behind a wall: no network, no reading of your home, no writing outside its own folder.

| Check | What has to be true |
| --- | --- |
| `base` | The change starts from the last commit of this installation |
| `has_tests` | It has code, and new tests |
| `in_place` | No file stands where a tool would load it by its name or its place: in a folder of the tools, with a new name in the top folder, in `python/`, in `scripts/` or in `docs/guides/check/`, hidden, as a file of settings, or as a program that runs while a Rust package is built. No file belongs to what a change is measured with or to the tests that only the full check runs, and git names every file |
| `asks_no_test` | No new line of the code asks in plain words whether a test is looking: not for `VITEST`, `pytest`, `cfg!(test)` or a name of the judge. And none loads a file from among the tests, because nobody makes a mistake in one, and the old tests run without it. Only the kernel and its stores have such lines, for the faults that a test puts into them, and those files are yours |
| `format` … `types_typescript` | The steps of `scripts/check.sh` that read the code pass, with the scripts of the base |
| `prompt_budget` | What the model reads about the tools is not too long. This step starts code of the program, so it runs where the code of the change runs |
| `lint_rust`, `build_rust` | The same as the steps above for Rust, when the change has some |
| `new_tests` | The new tests pass, and in the same files also the old ones that worked before. When the words of the error show that the wall was the reason for a no, it says what a test cannot do there. An old test that did not work before is no new one, also with other words in it, and neither is any test of a file that the base cannot load behind the wall |
| `asks_the_code` | The new tests pass on the same code in other words, each time that it comes. The judge puts it three times among the wrong versions, in an order that it draws by lot, and writes every version in the same way. So nobody knows the right one by its text, its folder, its date or the number of runs |
| `red_first` | At least one of them fails without the change, in an assertion. Only when the old code cannot begin it, because it uses something new, the functions without anything in them are asked instead. An error that ends it there is a no too when the test also notices a small mistake: that is how a repair of code looks that broke off |
| `mistakes_noticed` | The new lines with one small mistake each, up to 24 in every file and drawn by lot when there are more, without the tests that a file of Rust can hold itself: the new tests notice four of five or more, and at least one. To notice is to say no: a test that is gone then, or leaves itself out, notices nothing. And it is to say no again: a few of the noticed mistakes, drawn by lot, come once more later, and the same test has to say no to the same one. When one no does not come again, all others have to. What only an old test notices was known before, so it leaves the count, neither for the new tests nor against them. At least half of the wrong versions have to start, or else nobody knows anything. What is left over is told to you |
| `refusals` | Each test whose name begins with "refuses" or "never" fails on at least one wrong version, both times that this one comes. When such a test says no to none of the drawn mistakes, others are drawn for it, because a long file has many: up to three times, and only until half of the time that is left is over. There the no has to be an assertion (in Rust an error counts too), and the mistake that shows it comes four times more, among four right versions. The test has to say no to exactly the wrong ones. The count of `mistakes_noticed` stays the one of the first draw |
| `nothing_lost` | Every old test in a language that the change touches, and that passes on the old code, is still there and passes on the new code. One that brings no result there is asked once more, and that time the judge waits longer for a word, because a busy computer makes a test slow and not wrong. Tests in the other languages are not run and not counted. The tests of the release (`packaging/tests`), of the guides (`docs/guides/check/tests`) and of the desktop app (`apps/desktop/*/tests`) only the full check runs: a change may not touch them, and the receipt names them as not judged. When no old test works behind the wall, or, for a change of old files, none in the files that know most of the changed code, nothing old speaks about the change, and this is a no |
| `report` | The reports of the tests can be believed. See below |
| `tested_tree` | After all of this the files are still the ones that were sent |

The receipt names the commit that the change was judged on. A receipt without one counts for nothing. It also says what the judge has not seen:

- `judged` counts the old tests that work behind the wall. Together with `not_judged` that says how much stands behind `nothing_lost`: in a change of one
  file of `packages/cli`, on 2026-12-28, 4,453 old tests in TypeScript did not work there, about half of all.
- `near_not_judged` names at most six files of old tests: those that know most of the changed code and of which not every test could be judged. `REVERT.md` has one
  command that runs them outside of the wall. Run it before you say yes, and once more after the merge.
- `not_judged` counts the tests that work neither on the old code nor on the new one behind the wall: they open a port, ask for the list of
  processes, start a sandbox of their own, need a browser, write beside the code, read what a change is measured with, or wait for something that
  never comes there. Those of the release, of the guides and of the desktop app are among them, by the names of their files. The first 200 are named ([source](../../python/harness_eval/core/finding.py)), those of the near files before all others.
- `not_run` names the languages that the change does not touch, with the number of their test files.
- `not_noticed` names each place in the new lines where a small mistake was noticed by no new test. It also names the files in which nobody has made one,
  such as a table, a file that only helps the new tests, and those that have more places than were tried. Begin to read there: what the code does in these lines, nobody has asked.
- `known_before` is the number of mistakes that left the count, with the files of the old tests that noticed them. Such a test has passed
  three times on the right code, which stands among the mistakes by lot here too, and it is asked as it stands in the base. At most six files are asked, those that know most of the changed code, for at most twenty minutes.
  When the time was over before all were asked about, `not_noticed` says so.

But for the two cases of `nothing_lost` they are no reason to refuse a change, and nobody hides them: `REPORT.md` of the bundle has all of it. `scripts/check.sh --full` on your branch runs
them all.

No word of the judge names you. Your name, the name of your account and of your computer, your home folder and your mail address are taken out of
everything that it says, also out of the lines of a failed test.

A small change in TypeScript or Python takes some minutes. One in a part that much of the program uses runs almost every test of its language:
a repair in `harness_memory` took 39 minutes on a busy Mac, 37 of them for the old Python tests. A change of a contract runs the tests of all
three languages.

## When the judge believes a report

The code of a change works in the same programs as the tests that judge it. So the judge asks itself first whether it can believe what it hears
(decision [D69](../DECISIONS.md)).

- **No file.** Each test program tells its results through a pipe that the judge has opened for this one program. No other program has it. A
  second program can rewrite every file that it finds, and changes nothing.
- **Nobody writes the code.** While code of the change works, the code, the tests, their settings, the libraries and the kernel can only be read.
  Each run has a new, empty folder for the rest. So one test cannot give the next one another text.
- **Tests that have to fail.** With each run in which a "passed" counts go some tests that cannot pass: one says no, one throws, one says no after
  a while. A second file loads the code of the change first and does the same. Their names and their places are made for this one run. When one
  of them comes back as anything else, the whole report is worth nothing, and `report` says so.
- **A word is final.** What a test has once said cannot be taken back. What a hook before or behind the tests says counts too, also when the test program leaves the
  tests out for it or lets them pass. A report that says something twice, or about a test of another file, counts
  for nothing.
- **Nothing stays behind.** The judge looks which programs belong to a run: after each test program, and after the last one. A program can leave
  its parent, its session and its environment, but not its sandbox. The first program of the same run ends what a finished test has left: the
  system lets it reach no program outside of the run, so a wrong number cannot hit a program of yours.
- **Nothing in the memory that programs share.** It has no file and no program that holds it, and it stays until the computer starts again. Behind the
  wall nobody makes, reads or changes any.
- **Also when a run is broken off.** A test can end that first program too, or be another process every few milliseconds, and you can stop the
  check. Then the judge ends the rest itself. It takes only programs that began after the run and are in a sandbox, and of which the system says
  that they may write a file with a random name which only this run may write, and not the one beside it. The signal names one program and not a
  number, so whoever got the number since does not get it. What nobody can end is named, and the change is refused (`ERR_LEFT`).
- **Also when somebody kills the judge with `kill -9`.** The first program sees that and ends the tests with their groups. What a test has moved out
  of its group is ended by a small program that waits beside the judge while a run works, in a session of its own (`core/after.py`). It looks in
  the same way as the judge, and both see before each signal that the two files are still there: without them nobody is ended. When somebody kills
  that one too, such a program stays. No code behind the wall can kill either of them.
- **Nothing to look up.** The frozen tasks, the open tasks with their answers and the experiments are not there where code of the change works. The
  steps that see them only read the change, and they load no line of it.

### What a bad change can still do

- **Lie to a test that it knows.** Code and test work in one program. Code that knows the name of the running test can change `expect` for it,
  replace a part of `pytest`, or in Rust write the lines of a whole report and end the program. The names of all tests of this repository are known,
  so it can do that for every one of them. It can also give back a thing that says of itself that it equals everything. Only the tests that have to fail have new names, and it can leave those alone.
- **Behave well only while it is judged.** Behind the wall there is no network, no home and no history of yours, and code can see that. `asks_no_test` finds the plain
  questions and no hidden ones. Such code looks strange to whoever reads it: it puts a word together out of pieces, looks for the name
  of a test, or does something else when an address or a folder is not there.
- **Be lucky.** Code and tests can find out how often they were started, and what time it is. So a test can say no in every fourth run, whatever the version is. When it
  honestly notices 12 mistakes of 20, that helps it to the 16 that are enough ([the rule](../../python/harness_eval/core/check.py)) in four of a thousand trials, and with only five or ten mistakes in up to four of a hundred.
  A test that notices nothing gets nowhere with it. A test "refuses …" that never asks the code and says no in the right runs by luck gets past `refusals` in about one of
  seven trials when other tests stand beside it, and in one of eighty when it stands alone ([how it is asked](../../python/harness_eval/core/lot.py)). Look at what each of them asks.
- **Use what the tests do not ask.** The judge knows what the old tests know, and what the new ones ask. It looks for small mistakes in the new
  lines, and not for what is missing in them. One mistake of five may stay unnoticed, and `not_noticed` says where.
- **Answer the new tests by a list.** The tests and the code have one author. Tests that ask for three numbers, and code that knows just these
  three, look good to the judge. In the same way a test can know the whole code by heart: it takes the words of the judge out of it and compares the rest.
  The old tests, the comparison on tasks and the critic see more.
- **Break something now and then.** An old test that fails on the new code is asked once more, because a busy computer makes good tests fail too. What goes wrong only
  sometimes can get past that.
- **Take something away.** The judge makes its mistakes in new lines, and a line that is gone has none. Only an old test that asks about it says no. So a check of the
  core that no old test knows can go, and nobody hears of it. Look at the lines with a minus first.
- **Hide a word of yours.** The search for private words finds them in every usual form, and not when somebody has written them backwards or as numbers.
- **Disturb a test beside it.** Four test programs work at the same time in one folder for temporary files. One of them can end another or change its
  files there. Then a good change looks bad.

So read each line of the patch that starts a program, writes a file or knows a test by its name, and run the full check yourself.

### What a right change can meet

- A test can be right and still not work behind the wall. There no test can open a port, not even on `127.0.0.1`, reach one, end a program that is not its own, ask for the
  list of processes, start a sandbox or a browser, read what a change is measured with, or write beside the code. It can call the function that does the work,
  use a Unix socket in its folder for temporary files, and write a file there. The author hears this list before the first test, and the judge names the point of it
  when it was the reason.
- A part of the program that is only a port, or only the list of processes, can have no such test. Then the change is yours to make.
- A change that only takes lines away, only fills a table, or only calls one thing more has no line in which the judge could make a mistake. A count of nothing is a no, so such a change is
  yours to make too.
- A new test that reads the text of the code, or a file of it, is refused by `asks_the_code`. Ask what the code does.
- A new test that fails now and then, for example because a busy computer needs longer than it waits, is refused too. It is asked on the right code six times,
  and a word is final: a test with `retry` that passes at its second try has failed.
- A new test that uses the memory that programs share, or a lock with a name such as those of `multiprocessing`, cannot pass behind the wall.
- A new file in the top folder or right below `docs/guides/check/`, a new package in `python/` and a new hidden file belong to a person.
- When the code uses a new function already while it is loaded, the version with nothing in its functions cannot be loaded. If the old code has
  nothing that the new tests could ask either, `red_first` says that nobody knows whether they are red. Let one test ask something that the old
  code already does wrongly, or use the function later.
- A changed file that begins a program when it is loaded is loaded once by a test that has to fail. It has a minute for that.
- `mistakes_noticed` asks only the new tests. A change that also puts much old code into another form meets it: the old tests know that code, and what
  they notice does not count here. Move the code in one change and add what is new in the next. A real change in Rust with 790 new lines in 15 files is
  refused too, after an hour: 203 small mistakes were made in it, and nobody noticed 104 of them. Its old tests in the kernel need so long that one mistake
  left the count before their time was over.
- A test that says nothing for three minutes is ended, and counts as broken.
- A change of an old file whose near tests all need a port, a sandbox or something else that is closed behind the wall is refused, however good it is. Then it is yours to make.

### How strict that is

Eleven real commits of this repository, made before anybody knew this judge, whose new tests work behind the wall. Each was asked up to `refusals`, on
2026-12-27 on a busy Mac. Only three would have come through:

| Commit | Changed lines | Small mistakes | Known before | Noticed by nobody | Answer | Time |
| --- | --- | --- | --- | --- | --- | --- |
| `3781ae177` | 49 | 33 | 2 | 3 | yes | 3 min |
| `20f8684da` | 36 | 28 | 2 | 5 | yes | 10 min |
| `a8858983b` | 14 | 7 | 0 | 1 | yes | 25 min |
| `b52d20bb4` | 19 | 14 | 0 | 3 | no: 11 of 14 | 37 min |
| `d940166bb` | 12 | 16 | 0 | 4 | no: three of four | 2 min |
| `b4e07378a` | 25 | 14 | 0 | 4 | no | 3 min |
| `fc75f6f14` | 19 | 15 | 0 | 5 | no | 2 min |
| `c08b5e5b7` | 11 | 13 | 0 | 5 | no: no test asks who owns the folder | 4 min |
| `377ca4894` | 31 | 23 | 3 | 8 | no | 7 min |
| `931727ec0` | 13 | 2 | 0 | 2 | no: both are the indent of a file | 7 min |
| `1a1e2a5dc` | 4 | 3 | 0 | 3 | no: its test reads a page, and passes without the change | 1 min |

Most of what nobody noticed is a real gap: one half of a condition, or the last value that is still allowed. The long times are
those of slow test files, which start again for each mistake. So whoever writes the change has to ask for
each part of a condition and for both sides of each limit. The order to the author says that since then, before the first test.

## The bundle

| File | What is in it |
| --- | --- |
| `change.patch` | The change, for `git apply --index` on the commit that `bundle.json` names. It was applied once before you got it, and it gave the very code that was tried |
| `REPORT.md` | What was found out about it, to read: each check of the gate with its number, the judge, the critic, the protected list, the files |
| `bundle.json` | The commit, the files, the word of the gate with its numbers, the checks of the judge, the costs, who has written it, and the digest of the frozen tasks |
| `REVERT.md` | How to try it on a branch, how to take it, how to take it back |
| `evidence/` | What was declared before the comparison, and the base |

The word of the gate has the mark of your kernel, made with a key that only the kernel has, and it names the change by its digest. That is the signature
of the bundle: without the mark there is none, and `bundle` makes the folder again from the store and compares it.

So `bundle` also says whether it is `current` or `outdated`. It is outdated as soon as the program has another commit with other files, somebody has
touched a file of the folder, or the gate has said something else. Then the evidence is about a program that is not there any more, and the change has to be tried again.
It is outdated too when the change has ended, because you have said no to it, have taken it back, or have written something else. For such a change no new folder is made.

## The final report

`docs/FINAL-REPORT.md` reads the stored run of suite B, `evals/experiments/recorded/core.json`, as it reads the others: B1 to B4 and G2 are shown with the end that each one gave, and a file that somebody has changed, or one without one of its stories, stops the build. `python -m harness_experiments.final build` writes the report, and `check` says whether it agrees with the files.

## What does not work yet

- Nobody starts this by the clock. You start it, with the commands above.
- The command line shows no bundle: it is a folder. The Studio shows its report and whether it still fits, on the page of the change (Learn, "Before and after").
- After a merge nobody watches how the new code does in your work, as the harness does with its other changes. `undo` is yours alone.
- Sending a change to the public project is another step, with a search for private data before it (plan §10.8).
- The critic reads the whole change with its tests, and its question has a limit (60,000 letters, [PROMOTION.md](PROMOTION.md)). A long test file can make a good change too long. `prove` says so before it starts anything.
- In Rust a test counts as red when its assertion has no words of its own, because a panic does not say where it comes from.
- The judge was tried on macOS. On Linux it uses `bwrap` in the same way, and nobody has looked at it there yet. There a program of the same run
  can find the pipe of another one below `/proc`. What it writes there makes the report a broken one, and the change is refused.
