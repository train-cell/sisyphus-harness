# From a good run to a skill for a cheaper model

A strong model has solved a task. The distillation writes down how, and tries whether a cheaper model can do the same with
that text. Only then there is a proposal for a skill. It takes the same way as any other change: the gate of its ring.

<!-- check: reason each step needs a finished run, a model, and a person who reads the draft in between -->
```console
.venv/bin/python -m harness_memory.distill draft --app-home "$APP_HOME" --run run-7 --task sum-one --model big --out draft.json
# Read draft.json, shorten it, and say yes to exactly this text with the digest that `draft` has printed.
.venv/bin/python -m harness_memory.distill approve --draft draft.json --sha256 <digest> --out lesson.json
.venv/bin/python -m harness_memory.distill run --lesson lesson.json --suite examples/ --student student.json \
  --author "my-author --model big" --tokens 400000 --tokens-per-attempt 15000 --tokens-per-text 20000 --out work/
```

When you change the draft, its digest changes too. `approve` prints nothing and refuses a digest that does not fit.
The yes is as strong as your account: a program that runs commands as you could give it too. So the result is only a proposal.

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

There are at most three rounds. Before each one the largest possible cost is set aside; when that does not fit, the work ends with "not reached".
Everything is kept in the folder `--out`, one process at a time works in it, and the same command goes on after a crash or Ctrl-C.
What a stopped student or author used is unknown, so it stays charged with everything that was set aside for it.
A round that ended well removes the folder of its students. One that you give up leaves it (`root` in `round-N/places.json`) until the system clears its temporary place.

## The result

`{"reached": true, …}` with the skill, the tallies with and without it, all attempts, tokens and cost, the `origin`, and `like`: skills that say nearly
the same. One of those should be changed in place of a new one. `like` is `null` when nobody looked: give `--app-home` for that.
`proposal.json` has the same with the digests of the lesson, of the examples and of the journal of the runs, and with the version and the model of the student.
Nothing is installed. `{"reached": false, "reason": …}` says why not, also with the whole cost.

`level` is `tested-isolated` as long as the student is a script. That shows that the loop decides right, and says nothing about any model.
Only with `--allow-live` and a `permitted_route` in the arm (docs/guides/ARENA.md) it is `live`.

## The two programs

- **Author:** a command that reads one JSON object (`lesson`, `round`, `before`, `faults`) and prints `{"text": "<SKILL.md>", "tokens": 1200, "cost_usd": 0.02}`.
  `null` or a missing number is "unknown" and never zero: then the whole sum that was set aside stays charged. It has 10 minutes and 256 KiB ([source](../../python/harness_memory/distill/author.py)).
- **Student:** one arm of the arena as JSON. `{skill}` in its command is the folder of the skill, which can only be read. The arm without the skill gets an empty
  folder, so the skill is the only difference. A student that changes the skill by force ends the trial.
