# Plugins: write one, check it, take in one of a stranger

This guide is for whoever writes a plugin (an "organ") for the harness, and for the owner who takes one in. It covers the SDK
(`packages/organ-sdk`), the eight templates (`templates/organs`) and the check (`organ-sdk check`). It says what the program does today.
What does not work yet stands at the end.

## Begin with a template

Do this in the folder of the checkout. The check starts a kernel for tests, so build it first ([CONTRIBUTE.md](CONTRIBUTE.md#build-the-kernel)).

<!-- check: run at=checkout timeout=600 -->
```sh
source scripts/env.sh                                   # names the kernel for tests
cp -R templates/organs/toolpack_template ~/my-tools
node packages/organ-sdk/src/cli.ts check ~/my-tools
```

Change `organ_id`, `owner` and `purpose` in `organ.json`, then the program, its cases and its texts. Run the check after each step.

| Template | What it does |
| --- | --- |
| `skill_hook_template` | A skill (`SKILL.md`), and a hook that stops a message with signs that nobody sees |
| `tokenizer_template` | Estimates the tokens of a text, with its own rule for Greek |
| `toolpack_template` | Two tools with strict arguments, named in `tools.json` |
| `automation_template` | Makes a reminder for the scheduler: a cron expression and a `cron_blueprint/1` |
| `gateway_template` | Checks an outgoing message and cuts it into parts that the channel takes |
| `backend_template` | Makes the command that runs a program in a container without a network and without rights |
| `surface_template` | Checks a command of the user before the program gets it |
| `memory_context_template` | Finds the notes that fit a question, whatever the accents and capitals |

A gateway, a backend, a surface and a search are host code in the end (Ring 1). Their templates hold the part that decides, because the kit
can run that. The part that opens a connection, starts a container or draws on the screen is not in them.

## The folder

| File | What it is |
| --- | --- |
| `organ.json` | The manifest: ID, owner, purpose, kind, ring, version, rights, prompt cost, tests, versions of the protocol, steps to remove it |
| `entry.mjs` | The program. The kit always starts this one |
| `cases.json` | What the plugin must refuse and what it must accept. No model reads it |
| `tools.json` | Tool packs only: the list of its tools, each with its name, one text, the schema of its arguments and `reads_only`. The model reads it |
| `checksums.json` | Written when the folder is packed: the SHA-256 of each file, of all files together, and of the whole plugin |
| other files | `SKILL.md`, `hook.json`, a README, a file for a test |

The folder is refused before anything of it runs when

- a file is not UTF-8 text (`ERR_ENCODING`), or there is a link, a device or an empty folder in it. This holds for `organ.json` too;
- it has more than 256 files or more than 4 MiB (`ERR_TOO_LARGE`);
- a name has a backslash, a line break or a sign that nobody sees, or two names are one file on the disk of a Mac: they differ only by capitals, or by
  letters that have the same capital, such as `s` and the old `ſ` (`ERR_FILE_NAME`);
- a line looks like a key, a password, a home folder, a mail address or a telephone number, or has a sign that nobody sees. The answer
  names the file and the line and never the text (`ERR_SECRET`, `ERR_PERSONAL_DATA`, `ERR_HIDDEN_CHARACTER`);
- the versions in `compatibility` do not hold the version of the protocol that this harness speaks (`ERR_COMPATIBILITY`).

Greek and English are both fine, also in names of files and in answers.

## Kinds and rings

The kind says what a plugin is for. The ring says how much trust its content needs.

| Kind ([source](../../policy/promotion.json)) | Rings |
| --- | --- |
| `skill_hook` | 2A (text), 2B (script) |
| `tokenizer` | 2A (data), 2B (script), 1 (host code) |
| `toolpack` | 2B, 1 |
| `automation` | 2B |
| `gateway`, `backend`, `surface` | 1 |
| `memory_context` | 2A, 1 |

How a page gets into the Studio stands in [STUDIO.md](STUDIO.md#add-a-page).

Ring 2A is a short list of what is allowed: text with the ending `md`, `json`, `toml`, `yaml`, `yml` or `txt`, or a file named `LICENSE` or
`NOTICE`, that is not executable and does not begin with `#!`. Everything else is 2B at least: a script, an HTML page, an archive, a CSV table. A
`hook.json` is 2B too, because the harness starts its command. Host code (`rs`, `go`, `swift` and so on) is Ring 1. A right that acts
outside the plugin, such as `fs_write`, makes it 2B as well.

So a script that is renamed to `notes.txt` is still 2B when it begins with `#!`. Without that line it is a text, and nothing in the harness starts
a text. A manifest that names a lower ring than the content needs is refused (`ERR_RING_TOO_LOW`).

## Rights

`organ.json` lists the rights, each with its scope. Nothing else gives a right: not the text of a file, not the name of the plugin.

- `process_exec` names the programs that may be started: `entry.mjs`, a test, or `"."` for all of them. A program that no scope names is not
  started, and the kernel is not even asked (`ERR_RIGHT_NOT_DECLARED`).
- `fs_write` with `"."` lets the program write in its own folder. Without it, it writes nowhere.
- `fs_read` and `fs_write` know no smaller scope than `"."`, because the sandbox cannot give one (`ERR_SCOPE_UNSUPPORTED`).
- `network_connect` cannot be declared: the sandbox can only give the whole network or none.
- The other rights, such as `memory_read` or `gateway_send`, can be declared. **They give a program nothing today.** It runs in a sandbox
  without a connection to the kernel, so it has no way to use them.

Two walls stand around a program. Node starts it with its permissions, so it reads and writes only its folder and starts no other program. The
sandbox of the kernel stands around that: no network, no files of other projects, no secrets, none of your environment variables. The tests
in `packages/organ-sdk/test/refusals.test.ts` try eleven ways out, once through both walls and once with the sandbox alone.

## How a plugin works in a run

When a change with a tool pack is in use, the kernel runs its program for a run that asks (`trust.run_part`). Each question starts the program once:
`run(input, { project })` gets the input and gives back one JSON value, or throws a refusal that the model reads.

- It runs the version with which the run began. A version that was taken back, a part that you put away, and one that
  reads your project while you change your rules end at once.
- It has the rights of `organ.json` and nothing more: no network, no home folder, no key, no other program.
- `project` is the folder of the project when the manifest has `fs_read` for `.`, and null otherwise. It can only be read, and what your rules close stays closed.
  So does what your rules want you to be asked about, because nobody asks you while a plugin works.
- `fs_write` for `.` is the plugin's own copy of its files. That copy goes with the answer, so nothing is remembered between two questions.
- It finds the files of its version without `cases.json`, as it does in the check. A program that wants to can still tell the two apart, for example
  by the name of its folder, and answer differently in a run. No check sees that. What holds it then are its rights, which are the same in both, and
  whoever reads it before the yes.
- It has 10 seconds unless the run gives it more, and at most two minutes. Its answer may be up to one megabyte and 62 levels deep.

## The program

It exports `run(input)`. What it returns is the answer, as JSON. To refuse, it throws an error with a code:

<!-- check: run -->
```js
const refuse = (code) => Object.assign(new Error(code), { code });
export async function run(input) {
  if (typeof input.text !== "string") throw refuse("ERR_SHAPE");
  return { accepted: true };
}
```

It ends with its answer: a timer that it leaves behind ends too. A program that crashes, is stopped or prints something else has given no
answer, whatever it had printed before.

In the check, the input, the list of the files and the line that starts the program may have 64 KiB together
([source](../../packages/protocol/src/client/command.ts)). That leaves about 60 KiB for the input when the plugin has a few files, and an apostrophe (`'`)
counts as four bytes. With more than that the program is not started (`ERR_TOO_LARGE`). An answer may have 64 KiB
([source](../../packages/protocol/src/client/programs.ts)), and a longer one counts as none.

A skill can bring a hook. `hook.json` names the event and the command, as in [CLI.md](CLI.md#hooks). In the template the same `entry.mjs` is
the hook, when its first argument is `hook`. The harness grows no hook by itself until now. The command of a hook in the store is `["node", "<file of the hook ending in .mjs or .js>"]` or a program of the
system; a command that names another file of the hook (`["./guard.sh"]`) is refused at approval, because a run could change that file.

## A hook that the store has live

A hook that the store has live is written, whole, into a folder named by its ID under `hooks-live` in the home. That happens each time
that hooks are looked at, so the folder holds what is live now. It runs only after the owner's yes to exactly its digest (`hooks approve`),
as a hook in `hooks/` does. A new version is blocked until that yes: a blocked hook refuses the calls it would see, and does not forget
them. A rollback (or an undo that brings back an earlier version) blocks the hook in the same way. `plugin off ID` puts the plugin away
and takes the yes back, so `plugin on ID` brings the hook back as "off", and the owner says yes again before it runs.

A yes that the owner has taken back is taken back for that hook only: a hook in `hooks/` with the name of a tool pack keeps its yes, and a hook
part is put away by the `hook_id` in its `hook.json`. A run that is open keeps the version it began with, but the next hook call finds its yes
gone, so the hook does not run for that call. The terminal counts the live hooks as the `hooks` command does.

## A cron blueprint that the store has live

A live part of kind `cron_blueprint` is copied, whole, into a folder under `blueprints-live` in the home (the same way as a hook). The cron
service lists it as an offer, beside your jobs: "offered, not registered". An offer registers no job and runs nothing. Only your own yes, given
through the cron service's `save`, makes a job of it. An offer that the harness has made of a habit of yours brings its own schedule (`cron_offer/1`), and
`sisyphus cron task --offer ID` makes the job after that yes ([CRON.md](CRON.md#offered-jobs)). Your plugin cannot use this format: only the harness knows
what you ask for again and again. `plugin off ID` takes the offer away from the list. `sisyphus cron` shows
the offers under your jobs.

## The tools of a tool pack

A `toolpack` (and an offered job, with its one question) has a `tools.json`: a list of one to 32 tools ([source](../../packages/organ-sdk/src/tools-file.ts)), each with exactly these members: `name` (letters, digits, `_` and `-`, at most 64 ([source](../../packages/protocol/src/schema/admit.ts))),
`description` (a text, at most 8000 signs ([source](../../packages/protocol/src/schema/admit.ts))), `input_schema` (a JSON Schema object, admitted by the same rules as every tool of the harness) and
`reads_only` (`true` or `false`; a run that only plans is not given a tool that says `false`). The names are unique in the pack. A program is asked with `{tool, args}`, where `args` is an object that fits
the schema of `tool`. Each tool needs at least one positive case in `cases.json` whose `tool` is its name (`ERR_TOOLS` otherwise). The kit does
not know which tools the harness has, so a name that clashes with one of them is found when a part is in use, not here.

In a run, each tool of a pack is on the shelf under the name `organ__<pack>__<tool>`: `tool_search` finds it, and a call goes to the kernel,
which runs the program of the version that the run began with. A refusal of the program reaches the model as a failed call with its code and
words. An answer is the text of a stranger, as the answer of an MCP tool is, and the secrets in it are taken out before the model reads it.
A pack counts as offered once for each run, and as used only when one of its calls answered.

## The cases

<!-- check: parse -->
```json
{
  "negative": [{ "case_id": "n-1", "input": { "text": 7 }, "refuse": "ERR_SHAPE" }],
  "positive": [{ "case_id": "p-1", "input": { "text": "Γεια" }, "answer": { "accepted": true } }]
}
```

- At least **ten** negative cases have to count, and the program must refuse each with exactly that code.
- The same input counts once.
- A case counts for nothing when an empty program gives the same code, when a program that refuses everything does (`ERR_PLUGIN`, `ERR_PROBE`), or
  when the code stands in the input.
- Every positive case must be accepted. When it states an `answer`, the answer has to be that one. State it: without it, any answer passes.
- There are at most 100 cases. One has a minute, all together three. The first one that does not end stops the check.

The program is judged from a copy without `cases.json`, so it cannot look the answers up. **The kit cannot see whether a program has learned
its cases by heart.** Ten inputs in a list, each with its code, pass the check. Whoever reviews the change has to read the program: the critic
of the gate, and the person who approves it.

A plugin of plain text has no program, so its cases cannot run and it does not pass the kit. It needs no kit: a change of Ring 2A goes through
the gate without one ([PROMOTION.md](PROMOTION.md)).

## Tests of the plugin

`organ.json` names at least one test, and there are two kinds:

- `["organ-sdk", "text-test", "text-test.json"]` looks at texts. The JSON file names the `files`, what they `must_contain` and what they
  `must_not_contain`.
- `["node", "my-test.mjs"]` is a program of the plugin. `process_exec` has to name it. It passes when it ends with 0.

Each test must also be able to fail. The kit runs a text test beside empty texts, and any other test beside empty programs. A test that
still passes there tests nothing, and it is named (`own_tests_not_trivial`).

## The check

The check is the conformance kit of the plugin contract.

<!-- check: reason a pattern with placeholders in angle brackets and brackets for options -->
```sh
node packages/organ-sdk/src/cli.ts check <folder> [--out <file>]
```

It starts a kernel of its own in a temporary folder and stops it again. Your home, your rules and your keychain are not touched, and your
folder is only read. `HARNESS_KERNEL_BIN` names another kernel. The report is JSON. The exit code (see [`exit.ts`](../../packages/cli/src/exit.ts)) is 0 when everything has passed, 1 when
something has not, and 2 when the check could not run.

| Check | What has to be true |
| --- | --- |
| `manifest`, `content_scan` | The folder can be read, and no secret is in it |
| `ring_allowed`, `ring_kernel` | The kind has this ring, and the kernel says the same of the content |
| `prompt_cost` | The texts cost no more than `prompt_cost_tokens` says, and at most 2000 tokens |
| `package`, `restore_bytes` | It can be packed, and comes back byte for byte |
| `cases_file`, `cases_run`, `negative_minimum`, `negative_battery`, `positive_accepted` | The cases, as above |
| `own_tests`, `own_tests_not_trivial` | The tests, as above |
| `host_errors_stay`, `host_hang_stopped`, `host_flood_bounded` | On this computer a program that fails, hangs or writes too much is held |

The prompt cost counts every text but `organ.json`, `checksums.json` and `cases.json`, and no program. It is the upper bound of the kernel, so it is
more than a model will see.

This report is for you. Nobody can hand it in. When the harness has proposed a part, the kernel starts the same check itself, on the version
in its own store, and keeps the receipt that the gate reads (`promotion.check_part`). So the kit is Ring 0, like everything that it loads
(`@harness/protocol` and zod): no run of the harness writes it, and it takes no other package.

## A plugin of a stranger

`admitStranger(folder, { pin, origin, license })` takes one in:

1. The folder is scanned, like every plugin.
2. The `pin` is a digest of everything that the plugin says and holds, its rights and tests included. When it is another one, the plugin is
   refused (`ERR_DIGEST`). A packed plugin has it in `checksums.json`, as `plugin_sha256`, and `loadSource(folder).pin` gives it for a folder.
3. An imported plugin has to come with its license (`ERR_LICENSE`).
4. It has no right yet. A clean scan approves nothing.

`approveRights` gives the rights that the owner names, and only ones that the plugin declares. `renew` takes a new version, with a new pin. When
it asks for another right, another scope or another ring, the owner has to approve it again (`ERR_RIGHT_CHANGED`). A plugin with another ID,
owner or kind is no new version (`ERR_OTHER_PLUGIN`).

Nothing here needs an account or a server. The SDK opens no connection. Only `plugin get`, `plugin updates` and `plugin update` do, each time you call
them, and it is git that connects ([HUB.md](HUB.md#from-an-address)).

`plugin add FOLDER --license TEXT [--rights a,b]` takes such a folder in, with the owner's yes. A link, a folder inside the app home (also
by way of a link above it), a folder without a licence, or a folder that the scan refuses is refused, and nothing is stored. The licence is
a short text as SPDX writes it (`MIT`, `Apache-2.0 OR MIT`), and the store keeps it with the version. A name that begins with `rule.`,
`flags.` or `context.`, and the name of a skill that comes with the harness, is refused too: those are the harness's own parts, and a run
takes their words as its own. The owner sees the ID, the owner, the purpose, the kind, the ring, the version, the licence, the whole pin,
the prompt cost, and each right with the places it touches. A sign that gives a terminal an order, or that ends a line, is written out, so
no purpose can paint over the rights below it. One question follows (`[y/N]`). A no, and nobody at the terminal, end the command with 3 ([`exit.ts`](../../packages/cli/src/exit.ts)), and
nothing is stored.

A yes stores the version as the owner's rights allow it: its `organ.json` holds only the rights that were allowed. The kit has checked that
version, and the command proposes it to the promotion gate as the system, with the pin and the licence in the text of the change. The version
is NOT in use then. `plugin try FOLDER "goal"` tries it. It comes into use only after a trial that it wins and the owner's yes at the gate; this
command writes no word of the gate and gets around none of it. The next section says who begins that trial.

The kernel counts a trial for a run, so the command has one. For a plugin without a trial it stands in the session `plugin-add`, never in your
project, it is cancelled before the kit begins, and no account counts it as work. After a `kill -9` the same command goes on where the killed one was, and the next command for
another plugin ends the run that was left open.

A second version of a plugin that is in use keeps its ID and comes in its place when it has the same owner, kind, ring and rights, each
right for the same places. Its version, its purpose and its files may be others, and the question names both versions. Anything else is said
before the question, and nothing is stored: allow only the rights of the old one (`--rights`), or add it as a new part, with another ID,
after you have put the old one away (`plugin off ID`). The kernel looks again, and further: any other member of `organ.json` that is not the
same, another `tools.json` or `cases.json`, another file of settings, and an address that no file of the old version names are refused by
the gate (`ERR_MORE_RIGHTS`), and that version is a new part too. While a part is in the archive, no version of it is taken: bring it back
first (`plugin on ID`, or `plugins restore ID`).

### How it comes into use

The command says it before the question, because a yes is for the rights and proves nothing.

| Kind | How it comes into use |
| --- | --- |
| Tool pack | It wins a trial, and then you say yes once more (`evolve approve`). See below |
| Hook | No trial can show what a hook is worth. It works like one of your own: read it, copy its folder below `hooks` in the app home, and say yes to exactly its text with `hooks approve` ([hooks](CLI.md#hooks)) |
| Automation | No trial either. Make a job of your own with the same times (`cron add`) |
| Gateway, backend, surface, tokenizer, search | A person merges it into the program. The gate only keeps the version |

**The trial of a tool pack.** The cases that the pack must accept (`positive` in `cases.json`) are its examples. Twelve of them become tasks, which
your model does with the pack and without it, and the usual tasks are done with both as well, so that nothing else gets worse. A case counts as an
example when it has its answer, when no other one has the same input, and when another case of the same tool has another answer. A pack with fewer than twelve is
stored like before and waits, and you read that before you answer: ask whoever has written it for more. The template
`templates/organs/toolpack_template` has twelve.

**What the yes does.** The most that the whole trial may use is set aside: some 2,300 attempts
([how they are counted](../../python/harness_eval/gate/size.py)), on a model of your own computer without any money. For a model that costs money you read how many dollars, and what the night may spend (`flags set trust.night_dollars`). Its price has to stand in
`config/models.json` before your yes: without it no dollar is set aside, nothing begins with that model, and a price that comes later changes nothing. Then
`undo CHANGE` and add the pack again. The yes also switches on `tools.grown` and
`tools.deferral`, if they were off, and the question says so: without them no conversation has the tools of any plugin, and no attempt either.

**Who begins it.** The night, while `daemon` runs, or you with `evolve prove CHANGE`. Both need a model that `bench model` has measured, because one has
to judge ([EVOLVE.md](EVOLVE.md#what-the-harness-tries-at-night)). `evolve` and the page "Plugins in use" say what waits for its trial. When it has won, `evolve
approve CHANGE` is your last yes. `plugin off` switches it off, and `undo CHANGE` takes it away again.

**A newer version** may change neither its tools nor its cases, so its own cases say nothing about what it puts right. Name that yourself, or let whoever has
written it do it: `plugin add FOLDER --fixed FILE`, or `plugin update NAME --fixed FILE`. The file is a list of at least twelve cases as in `cases.json`:

<!-- check: parse -->
```json
[{ "input": { "tool": "count_words", "args": { "text": "two\nlines" } }, "answer": { "result": 2 } }]
```

Nobody believes the file. The trial does these tasks with the version in use and with the new one, and when the old one is right about them too, the new
one is rejected. Without the file the version is stored, and nothing brings it into use.

A folder with many plugins and an index is a hub: [HUB.md](HUB.md) says how you look at it before you add one (`plugin look PLACE`), how
`plugin add PLACE NAME` goes this same way, and how you give your own setup to somebody (`plugin bundle`).

## Try a plugin, and turn it off and on

`plugin try FOLDER GOAL` checks the folder with the kit first (`checkPlugin`, the same check as the one that runs on a plugin before it is
stored). If the kit does not pass the folder, nothing of it is kept, and the checks that failed are said. If it passes, the folder goes into the
store as a candidate, and the rights that it is tried with are said. `--rights a,b` allows fewer, as in `plugin add`. Nobody proposes it, so it
passes no gate and no run is given it as a version in use. The conversation that follows is of origin `test`: its run is given the tools of this
folder, and nothing that it does counts as use in the record of any part. A try records no switch marks either: `usedIn` is not told for it.
No model is asked when the conversation would have nothing of the plugin. While `tools.grown` is off, the command ends with 6 ([`exit.ts`](../../packages/cli/src/exit.ts)) and says how to
switch it on. A plugin without tools is only checked, and nothing of it is stored.

`plugin off ID` and `plugin on ID` put the plugin away and bring it back, with the owner's connection (`store.disable_organ` and
`store.enable_organ`). While it is off, no run is given its tools; the next run after `plugin on` is given them again. A call that is open when
it goes off ends at once with the words "this part is put away". What comes back has 30 days again ([source](../../packages/cli/src/plugins/commands.ts)) before anybody judges it: the engine turns
a plugin on and writes its account anew, on the page as well. A part without an account, for example a skill, the kernel turns on alone.

## An example: the check of a page

`templates/organs/page_check` is a whole tool pack and no template: ring 2B, one right (to run its own program), one tool, `check_page`. A model
that has written a page of HTML asks it whether the page may be shown. The example shows what a pack with real work looks like, with its cases,
its tests and a program in several files.

<!-- check: parse -->
```json
{ "tool": "check_page",
  "args": { "html": "<!doctype html>…", "strangers": ["the text of a mail that the page shows"], "works": true } }
```

A page that may be shown gives `{ "ok": true, "controls": 3, "reacting": 3 }`. Any other gives a code and one sentence that says where, for
example `src of img: the page may load and send nothing in line 12 of the page`. No word of the page or of a stranger is in it, because the answer
goes back to a model: a name is told only when it is one of HTML or of a browser.

| Code | What is wrong |
| --- | --- |
| `ERR_PAGE_BROKEN` | The HTML: an element without its end, one `id` twice, a label or a link to nothing, a button without a name, no language, no title. Also a `<!--` or `-->` in a script, because a browser takes it for a comment |
| `ERR_PAGE_SCRIPT` | A script does not compile, fails, or wants something that the check does not know |
| `ERR_PAGE_OUTSIDE` | It loads or sends something, goes to another address by itself, or has a page in it. A `fetch(` that nothing reaches counts too |
| `ERR_PAGE_UNSAFE` | A text of a stranger has become an element or a program, or could |
| `ERR_PAGE_STATIC` | With `works`: a button or a field does nothing. A link to `#` counts as a button; `#top` is the way to the top |

`strangers` are the texts that the page shows and that somebody else has written. Without them the check cannot know which words are foreign. It
plays the scripts against a small document of its own, uses every control, and tells everybody who listens to a mouse, a wheel or a window: it is
no browser. What it does not know it refuses, and says so. That is so for a canvas, a popover, `localStorage`, the clipboard, a script of the type
`module`, `<template>`, and signs such as `&star;`. `alert`, `confirm` and `prompt` show nothing, as in the preview; a `<dialog>` works.
`apps/web/e2e/page-check.spec.ts` compares it with Chromium on the sample pages (`evals/contracts/suite_a/fixtures/pages`).

An `ok` is no promise about what the check cannot know:

- It does not see how the page looks. A `<div>` that is drawn like a button and does nothing is not noticed beside a button that works, and a
  control counts as one that reacts when it changes something that nobody sees.
- A page can wait for a day, a fiftieth use or a small window. When it then calls `fetch` or `sendBeacon`, or opens a connection by its name, it
  is found. When it loads a picture, or hides the name (in pieces, behind a regular expression), it is not.
- A text of a stranger is known again when the page shows it whole, cuts it, or reads its signs once more (`%3C`, `&lt;`, `\x3c`). Any other way
  to change it hides it. A program that comes out of it is still refused; a heading is not.
- It does not say how much memory the page needs.

So the preview has to be a place without network and without the rights of the app, whatever the check has said.

`node:vm` is no wall. The page gets no object of the check, and should it get hold of one, the known ways from there to the answer are closed as
well; a test takes the first of the two away and sees the second hold. There is no third: the page and the answer live in one program, because a
pack may start no other, so a page that found a new way to `process` could write `ok` itself. What would still hold it is the sandbox around
every program of a pack: no network, no other file, no other program.

## A plugin that nobody uses

The harness keeps an account of 30 days for each plugin: the runs that used it and how they ended, the runs that had it at hand, its time, its
tokens in every prompt, and what it costs. From these numbers and fixed rules follows whether it stays. The rules stand in
`python/harness_evolve/homeostasis/rules.py`, and `docs/guides/CLI.md` ("Plugins that nobody needs") tells what the owner sees and does. What
that means for you who write one:

- Say honestly in `organ.json` what it is for. Two plugins of one kind that say nearly the same are shown to the owner together.
- What a plugin says about itself gives it no advantage. Only the kernel's ring says whether it runs code, and only its granted right
  (`secret_use`) that it may use a secret. The tokens that `organ.json` states for the prompt count until a run has measured them.
- A new version has 30 days again, like a new plugin.
- When it is archived, all versions, modes and rights stay, and `plugins restore` brings them back byte for byte.

## What does not work yet

| What | Today |
| --- | --- |
| The program of a plugin in a conversation | With the flag `tools.grown` on (off by default), a model finds the tools of a live tool pack with `tool_search`, and each call goes to the kernel (see above). Shown from start to end in `packages/cli/test/parts/grown-tools.test.ts`, where the word of the gate is written by a stand-in (`Changes`) and no trial of the arena runs. `sisyphus grow` makes such a pack ([EVOLVE.md](EVOLVE.md)), and `packages/cli/test/grow/story.test.ts` shows its whole way. Not shown: a run that has no `shell` class, and a version that goes live while a run is open (the kernel refuses it until the run ends) |
| A plugin of a stranger in use | Only a tool pack has a trial ("How it comes into use"). A pack with fewer than twelve examples, and a newer version without `--fixed`, is stored and only waits. The whole way of the template, from the folder until it is gone again, is shown in `packages/cli/test/parts/brought-story.test.ts`. There the trial begins and is stopped, and a stand-in writes the word at its end (`Changes`); `python/tests/harness_evolve/grow/test_brought_trial.py` has a small trial from its beginning to its end. Not shown: a trial of the full size with a real model |
| Install a plugin as one piece | There is no command for it. A hook lies in `hooks/`, or is live in the store, and needs your yes (`hooks approve`) and the flag `hooks.enabled`, and a skill goes through the gate. Both work from the next run on, without a restart |
| Archive and remove a plugin | Withdraw the hook, bring the old version of the skill back (`rollback`), and delete the folder. `uninstall` in the manifest is text for a person |
| The rights other than files and programs | They can be declared and give nothing (see "Rights") |
| Host code (gateway, backend, surface, search) | A person merges it |
| A yes to an offer of a cron blueprint | `sisyphus cron` shows the offer. One that the harness has made of a habit of yours is taken with `cron task --offer`. No command takes any other one as it is: you make a job of your own, with `cron add` or `cron task` |
| Plugins of strangers from a command, and bundles | `plugin add` stores a candidate, `plugin try` tries one, and `plugin bundle` writes a folder with your own for somebody else ([HUB.md](HUB.md)). Nothing sends such a folder |
| A list of the programs that may run | The sandbox alone starts `/usr/bin/curl`, which then reaches no address. Node's permissions refuse it before that. The kernel has a list of what is refused, and none of what may run |
| The rights in the ring of the kernel | The kernel works out the ring from the content alone, by `evals/contracts/rings.json`. That a right makes a plugin 2B is a rule of the check. A change is refused when `organ.json` names another kind or another ring than the change |

## Sharing a plugin

A plugin, a skill or a profile that you submit comes with its evidence: the cases that show it, and the output of the check (`node packages/organ-sdk/src/cli.ts check <folder>`). CI repeats the tests (`.github/workflows/ci.yml`). A number that comes with a submission is measured again before it counts, and it is never trusted as it is.
