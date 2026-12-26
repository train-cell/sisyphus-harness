# When the harness changes its own program

Most of what the harness learns is a part of its store: a skill, a rule, a setting, a plugin. Sometimes the program itself is wrong. This
guide says how the harness then writes a repair of its own code, who judges it, and what you get (plan §10.8, Appendix H10 "Core change
review"). It says what the program does today, and what does not work yet stands at the end.

**Nothing here changes the program that you use.** The result is a folder with a patch. You merge it, or you delete the folder.

## The way of a change

```sh
source scripts/env.sh
python -m harness_evolve cases  --app-home "$APP_HOME"
python -m harness_evolve core   --app-home "$APP_HOME" --case CASE --arm arm.json \
    --path packages/context/src/slots --author author.json
python -m harness_evolve prove  --app-home "$APP_HOME" --candidate CANDIDATE --arm arm.json --critic critic.json
python -m harness_evolve bundle --app-home "$APP_HOME" --candidate CANDIDATE
```

1. **Something smaller first.** As long as a setting, a skill or a rule for this weakness has not been tried, `core` answers `covered` and
   names it.
2. **A folder of its own.** The author gets the last commit in a new folder among the temporary files, without its history, without the tasks
   that will measure the change, and without a key. It is told what goes wrong in numbers, which files it is about, who uses them and which tests know
   them. No sentence of a person or of a model stands in the order.
3. **Tests first.** The author writes new tests and nothing else. They are started on the old code, and at least one has to fail there in an
   assertion. At least ten say what the code refuses or never does.
4. **The smallest change.** Only the named files may change, with new ones beside them: at most 5 files and 400 lines. No test that was there
   may change.
5. **What only you change stays.** After each step the kernel is asked about every file. One file of the protected list
   (`policy/ring0.toml`) ends the whole change, and nothing is left of it but the entry in the record.
6. **The judge.** `promotion.check_part` starts it, and `prove` asks for it before the first comparison. See below.
7. **The comparison.** The old and the new program stand side by side as two whole checkouts and do the same tasks. The gate decides by the
   rules in [PROMOTION.md](PROMOTION.md), and a critic reads the change before that. New files and new addresses count as no new right here,
   because all code of the program has the rights of the program. They stand in the report, so you see them before you merge.
8. **The bundle.** Only after the gate has accepted: `$APP_HOME/store/prs/<candidate>/`.
9. **You.** `evolve approve CANDIDATE` says yes to exactly this version, and changes nothing in the program. Then you merge the patch. `rollout` finds
   its files in the checkout of the kernel and writes down that the change is in use. `evolve reject CANDIDATE` says no at any time, also before anybody has tried it.

What you do in the code decides, and the record follows it:

| In the checkout stands | What the record says after `rollout` |
| --- | --- |
| the old code | the change waits for you: for your yes, or for the merge (`ERR_OWNER_MERGES`) |
| the change, and you have said yes | it is in use |
| something else, for example your own better version | undecided, because nobody has measured that. The same weakness may be tried again |

To take a merged change back, use `git revert` first and `undo CANDIDATE` after it. `undo` refuses as long as the change is in the code. A merged change is
no part of the last good state, because the store never had it: `restore` does not touch your code.

The author needs a model of level 2 (`bench model` measures it). `author.json` names the program that writes, the exact model behind it and
the most that both steps together may use:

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
| `in_place` | No file stands where a tool would load it by its name or its place: in a folder of the tools, with a new name in the top folder or in `python/`, hidden, as a file of settings, or as a program that runs while a Rust package is built. No file belongs to what a change is measured with, and git names every file |
| `format` … `types_typescript` | The steps of `scripts/check.sh` that read the code pass, with the scripts of the base |
| `prompt_budget` | What the model reads about the tools is not too long. This step starts code of the program, so it runs where the code of the change runs |
| `lint_rust`, `build_rust` | The same as the steps above for Rust, when the change has some |
| `new_tests` | The new tests pass |
| `asks_the_code` | The new tests pass on the same code in other words. So they do not know it by its text or its folder |
| `red_first` | At least one of them fails without the change, in an assertion |
| `mistakes_noticed` | The new lines with one small mistake each, up to 24 in every file: the new tests notice 80% or more |
| `refusals` | Each test whose name begins with "refuses" or "never" fails on at least one wrong version |
| `nothing_lost` | Every old test in a language that the change touches, and that passes on the old code, is still there and passes on the new code. Tests in the other languages are not run and not counted |
| `report` | The reports of the tests can be believed. See below |
| `tested_tree` | After all of this the files are still the ones that were sent |

The receipt names the commit that the change was judged on. A receipt without one counts for nothing. It also says what the judge has not seen:

- `not_judged` counts the tests that work neither on the old code nor on the new one behind the wall: they open a port, ask for the list of
  processes, start a sandbox of their own, need a browser, write beside the code, read what a change is measured with, or wait for something that
  never comes there. The first 200 are named.
- `not_run` names the languages that the change does not touch, with the number of their test files.

They are no reason to refuse a change, and nobody hides them: `REPORT.md` of the bundle has both lists. `scripts/check.sh --full` on your branch runs
them all.

No word of the judge names you. Your name, the name of your account and of your computer, your home folder and your mail address are taken out of
everything that it says, also out of the lines of a failed test.

A small change in TypeScript or Python takes some minutes. One in a part that much of the program uses runs almost every test of its language:
a repair in `harness_memory` took 39 minutes on a busy Mac, 37 of them for the old Python tests. A change of a contract runs the tests of all
three languages.

## When the judge believes a report

The code of a change works in the same programs as the tests that judge it. So the judge asks itself first whether it can believe what it hears
(decision D69).

- **No file.** Each test program tells its results through a pipe that the judge has opened for this one program. No other program has it. A
  second program can rewrite every file that it finds, and changes nothing.
- **Nobody writes the code.** While code of the change works, the code, the tests, their settings, the libraries and the kernel can only be read.
  Each run has a new, empty folder for the rest. So one test cannot give the next one another text.
- **Tests that have to fail.** With each run in which a "passed" counts go some tests that cannot pass: one says no, one throws, one says no after
  a while. A second file loads the code of the change first and does the same. Their names and their places are made for this one run. When one
  of them comes back as anything else, the whole report is worth nothing, and `report` says so.
- **A word is final.** What a test has once said cannot be taken back. A report that says something twice, or about a test of another file, counts
  for nothing.
- **Nothing stays behind.** The judge looks which programs belong to a run: after each test program, and after the last one. A program can leave
  its parent, its session and its environment, but not its sandbox. The first program of the same run ends what a finished test has left: the
  system lets it reach no program outside of the run, so a wrong number cannot hit a program of yours.
- **Also when a run is broken off.** A test can end that first program too, or be another process every few milliseconds, and you can stop the
  check. Then the judge ends the rest itself. It takes only programs that began after the run and are in a sandbox, and of which the system says
  that they may write a file with a random name which only this run may write, and not the one beside it. The signal names one program and not a
  number, so whoever got the number since does not get it. What nobody can end is named, and the change is refused (`ERR_LEFT`).
- **Open: a judge that somebody kills with `kill -9`.** The first program sees that and ends the tests with their groups. A program that a test
  has moved out of its group stays then, because nobody is there who could look for it. No code behind the wall can kill the judge.
- **Nothing to look up.** The frozen tasks, the open tasks with their answers and the experiments are not there where code of the change works. The
  steps that see them only read the change, and they load no line of it.

### What a bad change can still do

- **Lie to a test that it knows.** Code and test work in one program. Code that asks which test is running can change `expect` for this one test,
  replace a part of `pytest`, or in Rust write the lines of a whole report and end the program. The tests that have to fail have other names, so
  they do not see it. Such code looks strange to whoever reads it: it asks for the name of a test, for `vitest`, for `pytest`, or writes to its
  own output.
- **Use what the tests do not ask.** The judge knows what the old tests know, and what the new ones ask. It looks for small mistakes in the new
  lines, and not for what is missing in them.
- **Answer the new tests by a list.** The tests and the code have one author. Tests that ask for three numbers, and code that knows just these
  three, look good to the judge. The old tests, the comparison on tasks and the critic see more.
- **Hide a word of yours.** The search for private words finds them in every usual form, and not when somebody has written them backwards or as numbers.
- **Disturb a test beside it.** Four test programs work at the same time in one folder for temporary files. One of them can end another or change its
  files there. Then a good change looks bad.

So read each line of the patch that starts a program, writes a file or knows a test by its name, and run the full check yourself.

### What a right change can meet

- A new test that reads the text of the code, or a file of it, is refused by `asks_the_code`. Ask what the code does.
- A new file in the top folder, a new package in `python/` and a new hidden file belong to a person.
- When the code uses a new function already while it is loaded, the version with nothing in its functions cannot be loaded. If the old code has
  nothing that the new tests could ask either, `red_first` says that nobody knows whether they are red. Let one test ask something that the old
  code already does wrongly, or use the function later.
- A changed file that begins a program when it is loaded is loaded once by a test that has to fail. It has a minute for that.
- `mistakes_noticed` asks only the new tests. A change that also puts much old code into another form meets it: the old tests know that code, and what
  they notice does not count here. A real one in Rust with 790 new lines in 15 files had 99 of its 193 mistakes left over. Move the code in one
  change and add what is new in the next.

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

## What does not work yet

- Nobody starts this by the clock. You start it, with the commands above.
- The page and the command line do not show a bundle. It is a folder.
- After a merge nobody watches how the new code does in your work, as the harness does with its other changes. `undo` is yours alone.
- Sending a change to the public project is another step, with a search for private data before it (plan §10.8, card M5.5).
- In Rust a test counts as red when its assertion has no words of its own, because a panic does not say where it comes from.
- The judge was tried on macOS. On Linux it uses `bwrap` in the same way, and nobody has looked at it there yet. There a program of the same run
  can find the pipe of another one below `/proc`. What it writes there makes the report a broken one, and the change is refused.
