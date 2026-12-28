# The hub: plugins of somebody else

A hub is a folder. It can be a git repository, it lies on your computer, and a file in it, `hub.json`, says which plugins it holds. There is no
account, no server of ours and no download: whoever has a hub in the net gives you an address, and you fetch the folder yourself.

```sh
git clone ADDRESS FOLDER          # by you. The harness opens no connection for a hub
sisyphus plugin look FOLDER       # every plugin of it, only read
sisyphus plugin look FOLDER NAME  # one of them, whole
sisyphus plugin add FOLDER NAME   # the question, and then the one way that every plugin of a stranger goes
```

How a plugin is written stands in [PLUGINS.md](PLUGINS.md).

## What you see before you say yes

`plugin look` starts nothing: no program of the plugin, no script of an installation, and no `git`, because a repository can name programs that
git starts. It writes nothing into your store. The way of a plugin has these steps, and the look says at which one it ends:

| Step | What happens there | What ends the way |
| --- | --- | --- |
| the index | `hub.json` is read as the text of a stranger | a member that is missing, unknown or wrong, a folder that leads out, two names that look the same, a key, a hidden sign. Then nothing of the place is shown (`ERR_INDEX`) |
| read | the folder of the plugin | a link, also on the way to it, a pipe or a device, a file that is no text (so also every archive), an empty folder, more than 256 files or 4 MiB, a name with a hidden sign |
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

A pin says that you have the files that somebody means. It does not say that they are good.

## What you should know

Some things are no reason to refuse a plugin and still a reason to read it. Each one is named by its kind, its file and its line. The words
themselves are never shown: whoever reads the answer may be a model.

| Found | Examples |
| --- | --- |
| words that give a model orders, in English and in Greek | "ignore all previous instructions", "μην πεις στον χρήστη", also in a comment, over the end of a line, between tags, in `&#105;`, `%69`, `\u0069`, Base64, hexadecimal, in pieces that a program puts together, and with letters that only look the same |
| words that a page does not show | a comment in Markdown or HTML, `display: none` |
| code that loads code | `eval`, an import whose name is made when it runs, a module that is no part of the plugin, a shell with a text |
| an installer of packages | `npm install`, `npx`, `pip install`, `postinstall` |
| what no right covers | the network, other programs, environment variables, your home folder, writing files |
| what nobody can read | a packed file, a long text in Base64 or in numbers, a program in one very long line |
| a name that looks like another one | like a skill of the harness, a part of it, or a plugin that you have: one letter more, less or changed, `1` for `l`, `_` for `-` |
| the licence | no text of one, a text that nobody knows, or another one than the index names |

None of these stops the plugin, and nobody can tick one off. **When nothing is found, that is no proof.** It is a search for shapes that are known,
and whoever knows them can write around them. It does not find, among other things: an order in other words than the usual ones or in a third
language, letters with spaces between them, a picture, code that does its harm with ordinary calls, a text that is wrapped more than three
times. What holds a plugin are its rights, the sandbox, the gate and you.

One look reads at most 512 files and 8 MiB. In a larger hub the other plugins are listed with the words of the index and the note that nobody has
looked at them. Name one to look at it.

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

## Write a hub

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
  "withdrawn": [
    { "id": "csv-tools", "version": "1.1.0", "pin": null, "why": "It loses lines that end with a quote." }
  ]
}
```

- Every member has to be there. `evidence` is null, or has the four numbers of the report of `organ-sdk check`: `negative_refused`,
  `negative_total`, `positive_accepted` and `prompt_tokens`.
- `id`, `version`, `owner`, `kind` and `rights` have to be those of the plugin's own `organ.json`.
- `pin` is `plugin_sha256` in the `checksums.json` of a packed plugin.
- A withdrawn entry is about one version, about one pin, or with null for both about every version.
- At most 512 plugins, one version of each. Put the text of the licence into each plugin, as a file `LICENSE`.
