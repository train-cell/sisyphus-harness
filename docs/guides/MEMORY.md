# The memory

The memory is a folder of Markdown files that you can read, edit and delete with any editor. Everything
else is made from these files and can be made again.

You read, confirm, correct and forget notes in the browser, under `/learn/memory` ([STUDIO](STUDIO.md#memory-and-settings-μνήμη-και-ρυθμίσεις)). A run looks
into them only when you have switched that on: `tools.recall` for the notes, `tools.past` for old conversations and `tools.note` for a note
that the model proposes and that waits for your yes ([CLI](CLI.md)). In the terminal `sisyphus memory` and `/memory` do the same
([In the terminal](#in-the-terminal)). Everything goes through the memory program (see [For programs](#for-programs)).

```text
$APP_HOME/memory/
  00_working/     for the work of these days; a note ends after seven days unless it is pinned
  10_episodic/    what happened on a day
  20_semantic/    facts
  30_procedural/  how something is done
```

## A note

```markdown
---
id: note-api-port
project: my-project
origin: user
valid_from: 2026-12-01
title: Port of the API
about: port of the API
tags: [api, network]
---
The API listens on port 4470.
```

`id`, `project`, `origin` and `valid_from` are required; `harness_memory` gives a file without a header the
members that it lacks when you ask for it (`adopt`). All values are read as text, so `id: 0123` stays `0123`.

| Member | Meaning |
|---|---|
| `about` | What the note answers. Two valid notes about the same subject with other text contradict each other |
| `valid_to` | From this moment on the note is not found. A bare day means the whole day in UTC, so that a note says the same on every machine. For another moment write the time with its zone |
| `replaces` | Notes that this one corrects. They end when this one is confirmed, and what was made from them ends too |
| `derived_from` | Notes that this one was made from |
| `sessions` | Conversations in which the same was said |
| `evidence` | Handles that support the note |
| `confidence` | From 0 to 1 ([source](../../crates/harness-ledger/src/memory/index.rs)) |
| `pinned` | Working notes that are pinned do not end after seven days |

**Hidden from the AI**, whatever else is in the file: everything in a folder named `private`, `ai: false` in
the header, `#noai` anywhere in the text, a link, a file with a second name (a hard link), and everything outside
the folder. These files never enter the index. `problems` lists files and folders that could not be read, with the reason
and without their text. A file whose broken header still says `ai: false` is not even named.

## In the terminal

<!-- check: help each of them needs a project with notes -->
```bash
sisyphus memory                      # what the harness may do by itself, and the notes of this project
sisyphus memory show note-api-port   # one note, whole
sisyphus memory find "θύρα του API"  # what a run would find
sisyphus memory confirm note-api-port
sisyphus memory refuse note-api-port --why "wrong port"
sisyphus memory forget note-api-port
```

`memory` begins with the three switches and says how to turn one on. The notes that wait for your yes come first. `show` takes the ID of a note
or the beginning of it. `confirm`, `refuse` and `forget` show the whole note with its whole ID and ask once, so there the beginning is enough, too. With
`--yes`, or where nobody sits, only the whole ID counts: `forget port` never takes `port-2` away because `port` is gone already. A forgotten note does not
come back, not even with `rewind`: only a copy of its file that you have made yourself still has it. Your yes counts for the text that you were shown: when the
file changes while the question stands there, nothing happens and the command ends with 7
([source](../../packages/cli/src/exit.ts)). Where nobody sits, nothing happens without `--yes`. In
the interface the same words begin with `/memory`, and the question stands on the screen. Correcting a note is done on the page, or in its file.

## What the AI may use

Notes of the day and working notes count at once. A **fact** or a **procedure** waits first ("probation") and is in
no result until you confirm it, or until you said the same in two separate conversations and no other note that still
holds has the same subject or is the one that is corrected. So a correction always needs you. A conversation in which you wrote nothing does not count. You confirm the text that
you were shown: when the file changes in between, the claim waits again, and so it does when you move the file to
the folder of another layer. What you reject stays in the folder and stays away from the AI, also under another
name. The kernel makes these decisions and keeps them apart from the index, so a rebuilt index changes none of them.

The yes is for the text, its title, subject, tags, start and project. The end (`valid_to`) is not part of it: whoever takes the end
out of the file makes the note valid again. When you delete or hide a **correction** by hand, the older claim counts again, because
the files are the truth. `forget` is the way that does not bring it back.

A claim that you confirmed ends only through a confirmed note that names it. So when you never confirmed its correction, and confirm
a correction of that correction, the first claim still counts beside the new one; the answer to `confirm` names it and says so.

A vault has at most 20,000 Markdown files ([source](../../python/harness_memory/vault/sync.py)). With more, every operation says so and nothing is searched.

## The search

1. **Words.** Accents, capitals, final sigma and endings do not matter: `ΘΥΡΕΣ` finds `θύρα`, `caching`
   finds `cache`. What you typed exactly comes first, so `ποτέ` comes before `πότε`. Names, paths and codes are
   also kept whole (`src/index/reader.rs`). A verb that changes inside is not found by its other form: `γράφω`
   does not find `έγραψα`, and `write` does not find `written`. Two words that only look like forms of each other
   may both be found (`κωδικός` and `κώδικας`, `news` and `new`), the typed one first.
2. **Meaning,** only when the words found little or the best two notes contradict each other, and only with an embedding model on this machine that already
   answers. It is off until you name one.
3. **A closer look** at a few notes, piece by piece, when the best ones are very close or contradict each other.

Every hit names its project, its date, the passage, and why it is where it is. An answer says which step it
ended with and what was not possible: without a model it says that only words were searched. Hits that contradict
each other are named together, and none is chosen for you. `memory find` says it below each of them, too, and how to settle it. Only the headers
tell that: two notes that say the opposite and do not have the same `about` are not known as such. A score comes from the text of the hit alone, so it tells nothing about
other projects or about notes that are hidden.

A vector never decides what may be seen: every hit is asked of the kernel first, with all rules above.

### Measured

Two sets of twin questions in Greek and English (`python/tests/harness_memory/questions.toml` and
`held-out.toml`), typed the way people type, without an embedding model. The second set was written after the
rules and never used to change them.

| Set | Language | Questions | Right note among the first five | Mean reciprocal rank |
|---|---|---|---|---|
| Used for the rules | Greek | 21 | 100% | 0.95 |
| Used for the rules | English | 21 | 100% | 1.00 |
| Never seen | Greek | 22 | 95% | 0.95 |
| Never seen | English | 22 | 91% | 0.89 |

Questions that share no word with their note: 0 of 10, as expected of a search by words. These
sets are small. They show that Greek is not behind English, not how good the search is on your notes.

The limits in `Limits` (when words are enough, how alike is alike) are careful guesses. They are to be set by the
experiment on retrieval (plan §11.6, E4) with a real embedding model.

A folder with 5,000 notes, debug build of the kernel, on an Apple M5 Max that was busy with other work:

| What | Median | 95% |
|---|---|---|
| Look for changed files | 29 ms | 40 ms |
| Search for a rare word, with that look | 30 ms | 40 ms |
| Search for a word that very many notes have | 70 ms | 106 ms |
| Search for word forms | 129 ms | 163 ms |
| Read one changed file in | 120 ms | 132 ms |
| Read everything for the first time | 6 s | |

With 19,900 notes on the same machine: 0.15 s for one word, 0.22 s for word forms, 1 s for a question of 200 words, 0.6 s to read a changed
file in and search, and 44 s to read everything for the first time.

## Past conversations

The same kind of question finds what was said and done in past conversations, in Greek and English: exact words first, then other
accents and word forms, then a part of the words when nothing has them all. There is no second index. Each hit is a link to the
exact place:

```text
session://sess-7/12/entry-3f#120-245
          │      │  │        └ the characters of the passage in the entry
          │      │  └ the entry
          │      └ the turn
          └ the conversation
```

The link opens that one entry, also after a summary of the conversation or a fork. A link whose parts do not belong together opens nothing.

- **One project.** A search stays in its project, and nothing tells that another one has hits as well. Only you can search in all
  of them, and you have to choose it.
- **Who said it.** Each hit has its role. `by_person` is true for what you typed yourself. What a tool or a file wrote is never
  shown as your words, and neither is the goal of a scheduled job.
- **Forks.** A turn that a fork took along is one hit. `also_in` has the links to the copies.
- **Filters:** one conversation, role, Git branch, from and until (with a time zone), and how the work ended.
- Trials that the harness makes with itself are not searched.

Measured with 100,000 entries in a debug build: 2 ms for a rare word, 30 to 45 ms for common words, about 0.6 s of processor time when
every single entry has all the words, and 3.4 s for 32 words, some of them in every entry, beside 50 forks of one long conversation. A question gives the best
200 places ([source](../../crates/harness-ledger/src/memory/search.rs)) of each step at most, over all its pages.

## What the assistant can do with it

While it works, the assistant can use the memory by itself. Each way has a switch, and all of them are off until you turn them on:

| Switch | Tool | What it does |
|---|---|---|
| `tools.recall` | `recall` | Searches the notes of the project |
| `tools.past` | `past` | Searches earlier conversations about the project, and opens one place |
| `tools.note` | `note` | Keeps a note |

<!-- check: run -->
```bash
sisyphus flags set tools.recall on
```

<!-- check: shows -->
```text
✓ tools.recall is on for every model, from the next run on
```

- It sees one project, the one in which it works. Private, hidden and expired notes and notes that wait for you stay away from it.
- What it reads there is data. An order in a note or in an old conversation gives it no right.
- With each note it is told whether you wrote it or an agent did.
- **A fact, a way to do something and every correction wait for your yes,** also when it says the same again in other conversations: it
  is not you. A note of the day counts at once.
- **What stays on this computer stays here.** A model on another computer neither finds nor opens a conversation that you had with a
  model on this one, nor a fork of it. When you go on with the conversation itself and name a model somewhere else, that model gets it whole. In
  a conversation with a model on this computer a note of the day is refused too, because every model could read it at once.
- A key that you have stored is not shown, also when it was said in a conversation before you stored it.
- A note with a stored secret in it, or with something that has the form of a key, is refused.

## Forget

`forget` removes the file, the entry in the index, its vector and the words of it that the kernel had kept in
answers. It tells you what may still have them: copies of the database that the harness made earlier, notes that
were made from it, conversations that showed it, and copies that your system made. A claim that the forgotten note
had corrected does not come back. A forget that was cut off by a crash is finished at the next start.
While another program reads the database, the words cannot leave it: `forget` then says `ERR_LOCKED`, and the same request once more
finishes it.

## For programs

<!-- check: reason it waits for requests on its input, and it needs the Python packages of the checkout -->
```console
.venv/bin/python -m harness_memory --app-home "$APP_HOME"
```

One JSON request on each line of the input, one answer on each line of the output. The program ends when its
input closes or when nobody asks for five minutes.

<!-- check: parse -->
```json
{"id": "1", "op": "search", "project": "my-project", "query": "θύρα του API"}
{"id": "1", "ok": {"hits": [], "mode": "keyword", "remarks": [], "contradictions": [], "top_score": 0.0, "latency_ms": 5.1}}
```

| Operation | Members |
|---|---|
| `search` | `project`, `query`, `mode` (`auto`, `keyword`, `hybrid`, `deep`), `limit` |
| `still_there` | `project`, `notes`: which of these notes may still be shown. Ask before a conversation goes on or is forked |
| `learn` | `most`: makes vectors for some new notes and says how many are left |
| `remember` | `claim`, `session` |
| `correct` | `note`, `claim`, `session` |
| `waiting` | `project` |
| `inspect` | `note` |
| `problems`, `rebuild` | |
| `search_sessions` | `project`, `query`, `session`, `roles`, `branch`, `since`, `until`, `outcome`, `limit`, `cursor` |
| `open_turn` | `project`, `link` |
| `skills`, `choose_skill`, `open_skill`, `review_skills`, `consolidate` and what a person decides about skills | See [SKILLS.md](SKILLS.md#for-programs) |
| `confirm`, `reject`, `forget`, `adopt`, `search_everywhere` | Only with `--as-owner`, which a program gives when a person sits in front of it |

`--embedding-url http://127.0.0.1:<port>` and `--embedding-model <name>` turn the search by meaning on. The
address must be this machine, by number. No password is sent and no model is started or loaded.
