# From a good run to a skill for a cheaper model

A strong model has solved a task. The distillation writes down how, and tries whether a cheaper model can do the same with
that text. Only then there is a proposal for a skill, with its proof (`proposal.json`). **It waits for your yes:** `sisyphus learn` shows it, and nothing is used before that.
How you say yes and how you take it back stands below, under "The result".

<!-- check: reason each step needs a finished run, a model, and a person who reads the draft in between -->
```console
.venv/bin/python -m harness_memory.distill draft --app-home "$APP_HOME" --run run-7 --task sum-one --out draft.json
# Read draft.json, shorten it, and say yes to exactly this text with the digest that `draft` has printed.
.venv/bin/python -m harness_memory.distill approve --draft draft.json --sha256 <digest> --out lesson.json
.venv/bin/python -m harness_memory.distill run --lesson lesson.json --suite examples/ --student student.json \
  --author "my-author --model big" --tokens 400000 --tokens-per-attempt 15000 --tokens-per-text 20000 --out work/ \
  --app-home "$APP_HOME"
sisyphus learn                            # the skill that was found, and the line for your yes
```

`draft` reads the run from the kernel and does not start one, so the kernel of this home has to be at work (else `ERR_KERNEL_NOT_RUNNING`): it is while the lasting
program runs (`sisyphus daemon start`). `--run` is the whole ID of the run, as `sisyphus run … --json` prints it; a short one and `last` give `ERR_NOT_FOUND`. The teacher is the model that
the run has written down. `--model NAME` is for a run of an older program that names none, and another name than the one in the record is refused.

When you change the draft, its digest changes too. `approve` prints nothing and refuses a digest that does not fit.
The yes is as strong as your account: a program that runs commands as you could give it too. So the result is only a proposal, and `learn yes` asks you at a terminal.

## What has to be true

1. **The run is proven.** Every check of its receipt has passed, and at least one has evidence. The word of a model proves nothing.
2. **You have read the text.** Your yes covers this very text. Homes, mail addresses, phone numbers, secrets and the words that you give
   with `--private-word` stop it, a Greek name also in its other cases. What has no form, a name for example, only you can see.
   `from_outside` lists the kinds of tools through which words of others came into the run (`network`, `browser`, `mcp`, `gateway`).
   The mark stays with the proposal. What a command has fetched is not marked, so look at the steps.
3. **At least three examples** of the same kind, as tasks of the arena (docs/guides/TASKS.md). The author sees one of them.
   Of the others it hears only how many runs failed. The same task under another name does not count.
4. **Three runs at each example, and all of them succeed.** Two of three is luck. Each run is alone in a fresh folder of the arena
   and judged by its graders. A run that fails, is cut, takes too long or uses more than `--tokens-per-attempt` is no success. An attempt
   that was judged without a wall ends the work.
5. **The student needs the skill.** The same runs without it must fail somewhere. Otherwise the skill would only cost tokens.
6. **The skill gives nothing away.** It is one file `SKILL.md` with at most 3,000 tokens (estimated, to the high side), without private things, without twelve words in a
   row of the solution, and without a solution that is only one short line. A text that breaks this never reaches a student and costs one round.

The students get the skill and their work folder below a folder in the temporary place of the system that nobody can list, so nobody comes to the results, the examples or another run by
going up. It is no sandbox: what a program of yours can still read stands in docs/guides/ARENA.md ("What an arm can still do").

A student that ends with an error in every attempt of the first round, also without the skill, and never prints a word, cannot work here. The work ends then, with what it said last.
This answer stays in the folder: when you have put the student right, take a new folder for `--out`.
There are at most three rounds. Before each one the largest possible cost is set aside; when that does not fit, the work ends with "not reached".
Everything is kept in the folder `--out`, one process at a time works in it, and the same command goes on after a crash or Ctrl-C.
What a stopped student or author used is unknown, so it stays charged with everything that was set aside for it.
A round that ended well removes the folder of its students. One that you give up leaves it (`root` in `round-N/places.json`) until the system clears its temporary place.

## The result

`{"reached": true, …}` with the skill, the tallies with and without it, all attempts, tokens and cost, the `origin`, and `like`: skills that say nearly
the same. One of those should be changed in place of a new one. `like` is `null` when nobody looked: give `--app-home` for that.
`proposal.json` has the same with the digests of the lesson, of the examples and of the journal of the runs, and with the version and the model of the student.
`{"reached": false, "reason": …}` says why not, also with the whole cost.

With `--app-home` the skill then waits in that home, with its proof, and `waits` has the two words for your yes. Without it `waits` is `null`, and so it is while
new parts are switched off (`sisyphus learn on` lets them in). The same command hands the skill over later, and nobody is paid a second time.

<!-- check: help it needs a skill that was found; the test packages/cli/test/learn-taught.test.ts goes the whole way -->
```bash
sisyphus learn                            # each one that is not in this project, with its line
sisyphus learn yes skill.taught-… DIGEST  # shows how it was tried, where it is from and its whole text, and asks
sisyphus skills archive NAME              # takes it out of this project again. It waits as before
sisyphus skills archive taught-…          # you want to hear no more of it. `skills restore taught-…` brings it back
```

- **Your yes puts it into the project in which you are**, as `.agents/skills/NAME/`, with `proposal.json` beside it: whoever finds the skill there reads where it is
  from. From the next task on it stands in the list of that project ([SKILLS.md](SKILLS.md)). In another project you say yes again.
- **No gate has judged it.** The gate wants twelve examples of a weakness and some two thousand attempts ([PROMOTION.md](PROMOTION.md)), and three examples are enough here. It
  counts because you have read it and said so, like a skill that you write yourself.
- **Nothing of yours is written over.** When a skill with this name is there, `learn` names its place, and a yes is refused.
- **What you change is yours.** `skills archive NAME` takes only a copy away that is still what you said yes to, letter by letter.

`level` is `tested-isolated` as long as the student is a script. That shows that the loop decides right, and says nothing about any model.
Only with `--allow-live` and a `permitted_route` in the arm (docs/guides/ARENA.md) it is `live`.

## The two programs

- **Author:** a command that reads one JSON object (`lesson`, `round`, `before`, `faults`) and prints `{"text": "<SKILL.md>", "tokens": 1200, "cost_usd": 0.02}`.
  `null` or a missing number is "unknown" and never zero: then the whole sum that was set aside stays charged. It has 10 minutes and 256 KiB ([source](../../python/harness_memory/distill/author.py)).
- **Student:** one arm of the arena as JSON. `{skill}` in its command is the folder of the skill, which can only be read. The arm without the skill gets an empty
  folder, so the skill is the only difference. A student that changes the skill by force ends the trial.
  With this harness as the student (`evals/arena/ours.ts`, docs/guides/ARENA.md) `{skill}` cannot be its `--parts`: that is a folder of parts, and it refuses a skill that lies in it directly.
  Start it from a small program of yours that lays the skill into a new folder as `skill.NAME/SKILL.md`, or nothing for the arm without it, and gives that folder.
