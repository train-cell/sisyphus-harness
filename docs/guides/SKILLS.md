# Skills

A skill is a folder with a file `SKILL.md`: how one kind of work is done, in words. The AI gets the list of skills,
one line for each, and reads the text of a skill only when it uses it.

```markdown
---
name: release-notes
description: Writes the notes of a release from the commits. Use when somebody asks what changed in a version.
metadata:
  triggers-en: release notes; what changed in the version
  triggers-el: σημειώσεις έκδοσης; τι άλλαξε στην έκδοση
  not-for: git commit message
---
# How it is done
...
## Check
How you see that the result is right.
```

Only `name` and `description` are required. This is the open `SKILL.md` format, so skills written for other programs
work as they are. Members that we do not know are kept and shown, and mean nothing to us.

| Member | Meaning |
|---|---|
| `metadata.triggers-en`, `metadata.triggers-el` | Phrases that call for the skill, with `;` between them |
| `metadata.not-for` | Phrases that look alike and mean something else |
| `disable-model-invocation: true` | Only a person calls it, by `/name` |
| `allowed-tools` | What the author would like to have. It is shown to you and **gives no right** |

## Where they come from

| Source | Folder | ID |
|---|---|---|
| With the harness | `defaults/skills/<name>/` | `skill.<name>` |
| Installed | `$APP_HOME/store/artifacts/<id>/live/` | the ID of the artifact |
| Of a project that you trust | `.agents/skills/<name>/` and `.claude/skills/<name>/`, read in place | `project.agents.<name>`, `project.claude.<name>` |

An installed version with the ID of a skill that came with the harness takes its place. A link is never followed. A folder that
is no usable skill is listed with its reason and keeps no other skill out.

**Two skills with the same name** (also when only capitals, accents, `-` or `_` differ) are both refused by name, with the place of
each. Use the ID of the one you mean. The same file at two places counts once. A skill whose name is the ID of another one is
refused under that name too.

A workflow that you [show once](CLI.md#show-it-once) becomes a skill too. It waits in the store, and no AI gets it before it has been compared with and without
it. Nothing does that for a workflow that was shown yet. To use it now, copy it into the skills of your project: `learn show` prints the line that does it.

A skill that a strong model has [taught a cheaper one](DISTILLATION.md#the-result) waits in the store too. `learn` shows it, `learn yes` puts it into the project in which you are, with its
origin beside it, and `skills archive NAME` takes it out again.

## The list for the AI

It has at most 1,500 tokens ([source](../../python/harness_memory/curator/catalog.py)), whatever the number of skills is: first what you pinned, then what is used most. The last line says how
many are not named. They can still be found by words or by name. A stale skill is not in the list.

The kernel counts the tokens, with the tokenizer of the model that reads the list when it was found on this Mac. Otherwise it
estimates. In both cases the upper end of the count has to fit, so with an estimate the list names fewer skills.

In a run of `sisyphus` the list has the skills of the project only. A skill that came with the harness, or that is installed, reaches a run when
the flag `skills.fitting` is on and its words fit the task: then its text is sent along with the goal.

## In the terminal

<!-- check: help the lock needs a skill of that name -->
```bash
sisyphus skills                  # where each is from, what its line costs, when it was last used
sisyphus skills lock greek-text  # the harness proposes no change of this one
sisyphus skills unlock greek-text
```

`/skills` shows the same in the interface. Three things to know about the list:

- **What a line costs** is an estimate for one request. Only a skill of the project has a line in the list of a run, so every other one says
  `no line`: it costs nothing until its text is used.
- **When it was last used** is known while `evolve.observe` is on, because that is when the harness looks at tasks that have ended. Without it the list
  says `not counted` and not `never used`. For a skill of the project it always says so: the model opens that file by itself.
- **A lock** is the same mark as a pin on the page. Nobody proposes other words for a locked skill, a lesson does not go into it (it becomes a rule of
  its own), it is proposed for no merge and it is not put away. A proposal that was there before the lock stays until you answer it. A skill of the
  project, or one of your own, cannot be locked, because the harness never changes it.

## Which skill fits

No model is asked. A phrase fits when all its words, in any of their forms, stand close together in the request. The phrase with
more words wins, and a `not-for` phrase with as many words takes the skill out. When two skills fit equally well none is chosen and
both are named. A skill without phrases is found by three words of its description. `/name` always means exactly that skill, also in
brackets, in quotes or before a comma.

Measured with 30 requests that nobody used while writing the phrases (15 Greek, 15 English): 95 % of the chosen skills were right,
and no request that needed one was missed. The one wrong choice is "Write a poem about slow trains", which finds `slow-command`.

A reviewer then wrote 32 others that lean to the hard side. 22 of them needed a skill: 16 got the right one, 5 got none ("pytest is
red, please fix") and 1 got another one. Of the 10 that needed none, 3 got one ("Do not review the diff, just count its lines"): the
phrases do not see a "not". A skill is only a text that the AI reads, so a wrong one costs its tokens and gives no right.

## The curator

It keeps an account of each skill: uses, errors, tokens and time in the last 30 days ([source](../../python/harness_memory/curator/curator.py)), and how often you said that it was the wrong one or
that it was missed. Only your own work and scheduled jobs count. Trials that the harness makes with itself do not.

```text
active ── 14 days without use ──> stale ── 30 days without use ──> archived
   ^                                │                                 │
   └────────── used again ──────────┘<────────── restored ────────────┘
```

- **Nothing is deleted.** `restore_skill` brings a skill back with the same bytes, also your changes by hand.
- **What you turn off stays off.** Only you turn it on again. The review shows it as `disabled`.
- **Pinned skills, and skills that a scheduled job needs, are left alone:** what a job that is switched on names, what its goal calls
  for by a phrase, and what jobs used in the last 400 days ([source](../../python/harness_memory/curator/curator.py)). When a job cannot be read, nothing at all is put away.
- A skill that you missed in the last 30 days is left alone too.
- One review takes at most one step for a skill, so a wrong clock or two months of holidays put nothing away in one go.
- By itself it only puts away what is text (Ring 2A), and only when you have turned automatic changes on. Otherwise it proposes.
- Skills that say nearly the same are proposed for a merge. Which one stays is a change like any other and goes through the gate.
- **Without a count nothing is unused.** As long as `evolve.observe` or `skills.fitting` is off, or either is on for fewer than 30 days, or a task has ended that
  nobody has read yet, no skill is marked and none is put away ([source](../../python/harness_memory/curator/counted.py)). Without `skills.fitting` a task gets
  a skill only when you write its name, so that nobody used one would say little.

[The lasting program](AWAY.md#nightly-work) looks once in a night, while `evolve.homeostasis` is on (`evolve on` switches it on) and changes are not switched off.
In the morning you hear what is new, and once: which skills nobody has used for 14 days, which were put away, and which are yours to decide. It stands in `daemon status`, in
`history --nights`, on the page of away mode, and goes to your phone with the message of the night. Each of them is one command away from where it was:

<!-- check: help they need a skill that was put away; the test packages/cli/test/skills-away.test.ts does both -->
```bash
sisyphus skills restore NAME   # brings it back with the same bytes
sisyphus skills archive NAME   # puts one away in your name
```

A skill of a project is a file of yours, so `skills archive` leaves it alone. Only one that `learn yes` has put there, and that you have not changed, goes out again.

## Tidying the notes

`consolidate` looks at the notes of one project when nobody needs the machine, and stops within a fraction of a second when somebody does. It
answers why it did nothing. Two notes that say nearly the same become one proposal, and what notes of different conversations say again
becomes a proposal for a fact. Notes that differ in a number, in a "not" or in a word that stands in the place of another one ("with
Postgres", "with MySQL") are shown as a contradiction and never merged. That goes by the words alone, so two notes that say the same
in other words are shown as well, and very short sentences are not compared. Notes that end at different times are left alone.
Everything it writes waits for your yes; nothing is changed or deleted, and pinned notes are not looked at. What you refused is not
proposed again.

The night does this for each project that has notes, while `tools.note` is on, the switch that lets a model keep notes for you. It asks no model. When 85 % of a limit of yours for the
day or the month is used, it leaves the rest of the night alone ([source](../../python/harness_evolve/night/curate.py)). In the morning you hear how many notes wait for your yes (`memory` shows
them), and how many pairs contradict each other.

## For programs

The memory program (see [MEMORY.md](MEMORY.md#for-programs)) has these operations. `project_root` is the folder of a project that the
person trusts; without it there are no project skills.

| Operation | Members |
|---|---|
| `skills` | `project_root`, `model_id`: the list for the prompt, every skill, and the folders that are none |
| `choose_skill` | `request`, `project_root` |
| `open_skill` | `skill` (name or ID), `project_root`, `asked_by_person`, `model_id` |
| `review_skills` | One look of the curator, meant for once a day. `uncounted` says why no skill was called unused. The night makes the same look by itself |
| `consolidate` | `project`: one tidying of its notes, as the night does it |
| `pin_skill`, `archive_skill`, `restore_skill` | `skill`, and `pinned` for the first. Only with `--as-owner` |

`model_id` names the model that reads the text. `tokens` is the most that the text can cost it, and `counted_with` in the list is the
profile that counted: `estimate-without-tokenizer` when no tokenizer of this model was found.

A run says with its end which parts it used (`run.finish`), and the observer keeps it in the event of the task (`metadata.organs`):
`{"used": [{"part_id": "<id>", "tokens": <tokens>}], "offered": ["<id>"], "wrong": [], "missed": []}`.
