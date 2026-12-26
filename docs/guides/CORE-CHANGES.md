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
| `in_place` | No file lies in a folder of the tools, no name is new in the top folder or in `python/`, and git names every file |
| `format` … `types_typescript` | The steps of `scripts/check.sh` that read the code pass, with the scripts of the base |
| `lint_rust`, `build_rust` | The same for Rust, when the change has some |
| `new_tests` | The new tests pass |
| `asks_the_code` | The new tests pass on the same code in other words. So they do not know it by its text or its folder |
| `red_first` | At least one of them fails without the change, in an assertion |
| `mistakes_noticed` | The new lines with one small mistake each, up to 24 of them: the tests notice 80% or more |
| `refusals` | Each test whose name begins with "refuses" or "never" fails on at least one wrong version |
| `nothing_lost` | Every old test in a language that the change touches, and that passes on the old code, is still there and passes on the new code. Tests in the other languages are not run and not counted |
| `tested_tree` | After all of this the files are still the ones that were sent |

The receipt also counts `not_judged`: tests that cannot run behind the wall, because they open a port, ask for the list of processes, start a
sandbox of their own or need a browser. They are no reason to refuse a change, and nobody hides them: the number stands in the bundle.
`scripts/check.sh --full` on your branch runs them all.

A small change in TypeScript or Python takes some minutes. One that touches a contract runs almost every test, and that can take an hour or more.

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
- The code of the change and the tests of the base work in one folder with the same rights. So code that wants to deceive can write a report in
  which every old test has passed, and the judge believes it. The wall keeps it away from everything else, and the comparison on tasks believes
  no report, but it has few tasks. So read each line of the patch that starts a program or writes a file, and run the full check yourself.
- In Rust a test counts as red when its assertion has no words of its own, because a panic does not say where it comes from.
- The judge was tried on macOS. On Linux it uses `bwrap` in the same way, and nobody has looked at it there yet.
