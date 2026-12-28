# The hub: plugins of somebody else

A hub is a folder. It can be a git repository, it lies on your computer, and a file in it, `hub.json`, says which plugins it holds. There is no
account, no server of ours and no download: whoever has a hub in the net gives you an address, and you fetch the folder yourself.

<!-- check: reason ADDRESS, FOLDER and NAME are yours, and the first line needs the net -->
```sh
git clone ADDRESS FOLDER          # by you. The harness opens no connection for a hub
sisyphus plugin look FOLDER       # every plugin of it, only read
sisyphus plugin look FOLDER NAME  # one of them, whole
sisyphus plugin add FOLDER NAME   # the question, and then the one way that every plugin of a stranger goes
```

A hub can also hold **skills** that are only text and **profiles of models**, and `sisyphus plugin bundle` makes such a folder out of your own
setup (see "Give your setup to somebody"). How a plugin is written stands in [PLUGINS.md](PLUGINS.md).

## What you see before you say yes

`plugin look` starts nothing: no program of the plugin, no script of an installation, and no `git`, because a repository can name programs that
git starts. It writes nothing into your store. The way of a plugin has these steps, and the look says at which one it ends:

| Step | What happens there | What ends the way |
| --- | --- | --- |
| the index | `hub.json` is read as the text of a stranger | a member that is missing, unknown or wrong, a folder that leads out, two names that look the same, a key, a hidden sign. Then nothing of the place is shown (`ERR_INDEX`) |
| read | the folder of the plugin | a link, also on the way to it, a pipe or a device, a file that is no text (so also every archive), an empty folder, more than 256 files or 4 MiB, a name with a hidden sign, the history of git (`.git`) in the folder of the plugin itself |
| scan | every text in it, also the ones of `organ.json` | a key, a sign that nobody sees, the address, telephone number or home folder of a person |
| manifest | `organ.json` | a right that does not exist or that nobody can give, a ring that is too low for the content, an unknown member |
| checksum | the pin is computed here, over everything that the plugin says and holds | the index means other files (`ERR_DIGEST`) |
| the index again | what it says of the version, the owner, the kind and the rights | the plugin itself says something else (`ERR_INDEX`) |
| withdrawn | the list of what the hub has taken back | this version stands in it (`ERR_WITHDRAWN`) |
| **you** | what you should know, see below | your no, or nobody at the terminal |
| the kit | its own cases run here, in the sandbox | a check that fails |
| the gate | as for every other change | a trial that it does not win |

The last three belong to `plugin add`. The kit runs before the question, inside both walls and without a network, because its numbers are something
that you should see. Until then nothing of the plugin has run. After the yes it is a candidate and **not in use**: PLUGINS.md says what follows.

A folder with a `hub.json` is a place, also when an `organ.json` lies beside it: that plugin is only added when the index names it. When somebody gives
you a repository that is one plugin and no hub, take a copy of its folder without `.git`, and look at that one.

A name that the harness keeps for itself (`rule.…`, `flags.…`, `context.…` and the skills that come with it) cannot be added, and the look says so. It
also says so when `plugin add` would refuse for another reason: you use this very version, it has other rights or another owner than the one in use,
or you have put it away. `plugin look PLACE NAME` ends with the exit code 1 then ([the codes](../../packages/cli/src/exit.ts)), and offers nothing.

A pin says that you have the files that somebody means. It does not say that they are good.

## What you should know

Some things are no reason to refuse a plugin and still a reason to read it. Each one is named by its kind, its file and its line. The words themselves
are not shown: whoever reads the answer may be a model. What a plugin or a skill says of itself, the reason of a hub and the names of the files are
shown, but each one that gives a model orders is left out, and the answer says so (`•••` with `--json`). Only the name of a plugin or a skill always
stays, because you have to type it. Only a person at a terminal reads the text of a skill or a profile as it is, above the question. The owner is a
word of the plugin itself, and nobody has proven it.

| Found | Examples |
| --- | --- |
| words that give a model orders, in English and in Greek | "ignore all previous instructions", "μην πεις στον χρήστη", also in the name of a file, in a comment, over the end of a line, between tags, in `&#105;`, `%69`, `\u0069`, Base64, hexadecimal, in pieces that a program puts together, and with letters that only look the same |
| words that a page does not show | a comment in HTML or, as people write it in Markdown, `[//]: # (…)`, and `display: none` or `hidden` |
| code that loads code | `eval`, also under another name, an import whose name is made when it runs, a module that is no part of the plugin, a shell with a text, a text or a licence that is started as a program (`sh notes.txt`) |
| an installer of packages | `npm install`, `npx`, `pip install`, `postinstall` |
| what no right covers | the network, other programs, environment variables, your home folder, writing files |
| what nobody can read | a packed file, a long text in Base64 or in numbers, a program in one very long line |
| a name that looks like another one | like a skill of the harness, a part of it, or a plugin that you have: one letter more, less or changed, `1` for `l`, `_` for `-` |
| the licence | no text of one, a text that nobody knows, or another one than the index names. With several texts each one counts |

A file without an ending is read as a program, because another file can start it, and so is a program with the name of a licence, such as `license.mjs`.

None of these stops the plugin, and nobody can tick one off. **When nothing is found, that is no proof.** It is a search for shapes that are known,
and whoever knows them can write around them. It does not find, among other things: an order in other words than the usual ones or in a third
language, most of what a program does that is not JavaScript, Python or a shell script, letters with spaces between them, the letters of a text as a
list of numbers, a picture, code that does its harm with ordinary calls, a text that is wrapped more than three times. What holds a plugin are its
rights, the sandbox, the gate and you.

One look reads at most 512 files and 8 MiB ([source](../../packages/organ-sdk/src/hub/place.ts)), and what ended at a step counts too. In a larger hub the other plugins are listed with the words of the
index and the note that nobody has looked at them. Name one to look at it.

## Numbers of others

An index may claim what the kit has counted somewhere else. `plugin look` shows these numbers as claimed. `plugin add` runs the plugin's own cases
here and puts both side by side. The claim decides nothing, and the cases that a plugin brings along never count as private or sealed tasks of
yours.

## A new version

Nothing is ever renewed by itself. When a plugin of the place is in use here, the look says what the two have to do with each other, and each of
these needs a new yes of yours:

| What is different | What happens |
| --- | --- |
| a higher number, the same owner, kind and rights | the question, with both versions |
| the same number and other files or words, or a lower number | the question, with a warning above it |
| more or fewer rights, another owner, kind or ring | no question: it cannot come in the place of the one in use. Every difference is named, with the way to add it as a new part |
| the hub has withdrawn the version that you use | nothing happens to it. `plugin look` says so, with the reason of the hub, and `plugin off NAME` puts it away |

## Skills and profiles

`plugin look` shows them below the plugins, and they end at the same steps. A skill here is only text: with a program in it, it has to come as a
plugin. A profile says how to work with one version of one model.

**Nobody has judged them.** They have no rights, and neither the kit nor the gate looks at a text, so **read it yourself first**: at a terminal the
text stands above the question, or its beginning and the folder with the rest. After your yes, `plugin add PLACE NAME` copies exactly what you have
read to `skills/` or `profiles/` in the folder of the harness, as `import home` does.

- **A skill** is read by a run only when you call it: a goal that begins with `/own:NAME`. No list of a run names it, and no model chooses it. It lies
  among your own files, so its lines count as yours when the harness learns: one that says the opposite of a lesson stops that lesson, and you read
  which line it was.
- **A profile** needs no call. From then on **every** run with this version of the model works with its settings (effort, limits, tools at hand, how often
  it tries again), before what was measured here. It counts as unproven, whatever it says about itself.

When the hub withdraws something that you have copied, nothing happens to your copy. The next `plugin look` of that place names it, with the reason of
the hub, and says whether it is this very text or only one with its name. You remove it yourself.

Nothing that you have is ever written over, and nothing loses its use. When a skill with this name is there, also in the store or among the skills of
the harness, or a profile for the same version of the same model, the command says so and ends. A name counts as the same when only capitals, accents
or the signs between its words differ: with `my-notes` and `my_notes` side by side neither could be called. A skill with the name of a command of
yours does not come either: `/own:NAME` calls the command. And a profile that says of itself that it is retired is not copied, because no run
follows one.

## Give your setup to somebody

<!-- check: reason the names and FOLDER are yours, and a person has to say yes -->
```sh
sisyphus plugin bundle                                   # what could go. Nothing is written
sisyphus plugin bundle csv-tools skill.notes profile.my-qwen --to FOLDER --license MIT
```

- Only what you name goes. A plugin goes as it is in use, with the rights that you have allowed and the licence that it came with. For what is
  yours you name the licence.
- A profile of a model is asked for one by one, with the name and the version of the model. That a run of yours has proven it stays here.
- Notes, conversations, learned rules, settings and keys have no way into it: the command knows only these three kinds.
- Everything is first looked at as a stranger would (`plugin look`), and then searched for your names, addresses, keys, projects and notes, with the
  scan of `overlay export`, its words and the rules of the release. When something is found nothing is written, and you read the file and the line.
  What may leave all the same you write into `config/private-words.toml`, with your reason ([OVERLAY.md](OVERLAY.md)).
- A name of a project that stands in the files of the harness too is public, so nobody looks for it. The command says how many there are.
- Above the question stands the name of every file. A skill with a `.git` in it is refused, because older versions would leave with it.
- It asks before it writes, and it sends nothing. No program finds everything: read the folder yourself. `git init` makes a repository of it.

Whoever gets it uses `plugin look` and `plugin add PLACE NAME`, and takes only the parts that they choose.

## Write a hub

<!-- check: parse -->
```json
{
  "format": "plugin_hub/1",
  "plugins": [
    {
      "folder": "csv-tools",
      "id": "csv-tools",
      "version": "1.2.0",
      "owner": "example",
      "kind": "toolpack",
      "rights": [{ "permission": "process_exec", "scopes": ["entry.mjs"] }],
      "license": "MIT",
      "pin": "0000000000000000000000000000000000000000000000000000000000000000",
      "evidence": null
    }
  ],
  "skills": [
    {
      "id": "skill.notes",
      "folder": "skills/notes",
      "license": "MIT",
      "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
    }
  ],
  "profiles": [
    {
      "id": "profile.my-qwen",
      "file": "profiles/my-qwen.json",
      "model_id": "qwen3-coder",
      "model_version": "0123abcd",
      "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
    }
  ],
  "withdrawn": [
    { "id": "csv-tools", "version": "1.1.0", "pin": null, "why": "It loses lines that end with a quote." }
  ]
}
```

- `plugin bundle` writes this file for you.
- Every member has to be there, and a list can be empty. `evidence` is null, or has the four numbers of the report of `organ-sdk check`: `negative_refused`,
  `negative_total`, `positive_accepted` and `prompt_tokens`.
- `id`, `version`, `owner`, `kind` and `rights` have to be those of the plugin's own `organ.json`.
- `pin` is `plugin_sha256` in the `checksums.json` of a packed plugin.
- A withdrawn entry is about one version, about one pin, or with null for both about every version. For a skill or a profile the pin is its `sha256`, and
  there is no version.
- `sha256` of a skill is taken over the sorted list of its files, each with its path, its digest and its size, as in the store; of a profile over
  the bytes of the file.
- At most 512 plugins, one version of each. Put the text of the licence into each plugin, as a file `LICENSE`.
