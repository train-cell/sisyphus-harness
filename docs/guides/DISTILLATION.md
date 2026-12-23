# From a good run to a skill for a cheaper model

A strong model has solved a task. The distillation writes down how, and tries whether a cheaper model can do the same with
that text. Only then there is a proposal for a skill. It takes the same way as any other change: the gate of its ring.

```console
python -m harness_memory.distill draft --app-home "$APP_HOME" --run run-7 --task sum-one --model big --out draft.json
# Read draft.json, shorten it, and say yes to exactly this text with the digest that `draft` has printed.
python -m harness_memory.distill approve --draft draft.json --sha256 <digest> --out lesson.json
python -m harness_memory.distill run --lesson lesson.json --suite examples/ --student student.json \
  --author "my-author --model big" --tokens 400000 --tokens-per-attempt 15000 --tokens-per-text 20000 --out work/
```

When you change the draft, its digest changes too. `approve` prints nothing and refuses a digest that does not fit.

## What has to be true

1. **The run is proven.** Every check of its receipt has passed, and at least one has evidence. The word of a model proves nothing.
2. **You have read the text.** Your yes covers this very text. Homes, mail addresses, phone numbers, secrets and the words that you give
   with `--private-word` stop it. What has no form, a name for example, only you can see.
3. **At least three examples** of the same kind, as tasks of the arena (docs/guides/TASKS.md). The author sees one of them.
   Of the others it hears only how many runs failed.
4. **Three runs at each example, and all of them succeed.** Two of three is luck. Each run is alone in a fresh folder of the arena
   and judged by its graders. An attempt that was judged without a wall does not count.
5. **The student needs the skill.** The same runs without it must fail somewhere. Otherwise the skill would only cost tokens.
6. **The skill gives nothing away.** It is one file `SKILL.md` with at most 3,000 tokens, without private things, and without twelve words in a
   row of the solution. A text that breaks this never reaches a student and costs one round.

There are at most three rounds. Before each one the largest possible cost is set aside; when that does not fit, the work ends with "not reached".
Everything is kept in the folder `--out`, so the same command goes on after a crash.

## The result

`{"reached": true, …}` with the skill, the tallies with and without it, all attempts, tokens and cost, and `like`: skills that say nearly the same.
One of those should be changed in place of a new one. `proposal.json` has the same with the digests of the lesson and of the examples.
`{"reached": false, "reason": …}` says why not, also with the whole cost.

`level` is `tested-isolated` as long as the student is a script. That shows that the loop decides right, and says nothing about any model.
With `--allow-live` and a permitted arm (docs/guides/ARENA.md) it is `live`.

## The two programs

- **Author:** a command that reads one JSON object (`lesson`, `round`, `before`, `faults`) and prints `{"text": "<SKILL.md>", "tokens": 1200, "cost_usd": 0.02}`.
  `null` or a missing number is "unknown" and never zero: then the whole sum that was set aside stays charged.
- **Student:** one arm of the arena as JSON. `{skill}` in its command is the folder of the skill. The arm without the skill gets an empty folder at the same
  place, so the skill is the only difference. A student that changes the skill ends the trial.
