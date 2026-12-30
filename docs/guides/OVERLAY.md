# Your own version of the harness, new releases under it, and changes that leave

Sooner or later your copy of the program is not the one of the release any more: you have changed a line yourself, or you have accepted a repair that
the harness wrote for itself ([CORE-CHANGES.md](CORE-CHANGES.md)). This guide says where such changes live, how a new release comes under them, how you
get back when it was a mistake, and how a change leaves for the public project without anything private in it (plan §10.8, §16.2). It says what the
program does today, and what does not work yet stands at the end.

**The harness never writes to a branch by itself, and it sends nothing.** Each step here is a command that you type. It first shows what would happen
and asks. `--yes` is the yes for a script; without a person and without `--yes` nothing happens and the exit code is 3
([the codes](../../packages/cli/src/exit.ts)).

## The overlay

A local git branch with the name `overlay`, in the checkout out of which the program runs. It begins at a release, and every commit after that is yours.

<!-- check: help it works on the branches of your checkout -->
```sh
sisyphus overlay                 # where it stands: the release, your changes, what waits
sisyphus overlay begin           # makes the branch. Your other branches stay as they are
sisyphus overlay take CHANGE     # puts an accepted change on it, as one commit
sisyphus overlay drop CHANGE     # takes it back with a new commit
```

- `begin` names what is not committed yet and stops. `--with-edits` puts it into a first commit, "Manual changes", also new files. What your git leaves
  out, here or in every repository, stays out of it. When you have commits of your own already, `--release COMMIT` says where you come from.
  Without it the commit of now counts as the release. When no tag and no branch from elsewhere has that one, the command says so before your yes: it is
  most likely yours, and whoever does not have it cannot use what you export.
- `take` wants three things: the gate has accepted the change, you have said yes to it (`evolve approve`), and the program is still the one that it was
  measured with. Afterwards the record of the harness says that the change is in use.
- `drop` leaves alone what came later. When later changes are in the same lines, nothing happens and the files are named.
- No command here works while a run uses the files, while something is not committed, or while git is in the middle of something else.
- The files on your disk have to be the bytes that git holds. A checkout from which `git sparse-checkout` leaves files out is refused. With
  `core.autocrlf` or a filter in `.gitattributes` every file that they change counts as "not committed", and nothing begins. Do not take `--with-edits`
  then: it would commit all of them as they stand on the disk.

## A new release

<!-- check: help it works on the branches of your checkout -->
```sh
sisyphus overlay update --from PATH
sisyphus overlay update --from PATH --release NAME
sisyphus overlay back
```

`PATH` is a folder with a repository of the project on this computer, or a file of `git bundle`. The command opens no address: get the release with your
own git first. Only its commits and files come in. No tag, no branch and no setting of that folder does, and no hook, filter or driver that it names is
started. A clone made with `git clone --depth` has only the newest commits. When some between your release and that one are missing, nobody can say
whether it comes after yours, and the command says so: `git fetch --unshallow` in that folder brings the rest. When you have fetched the release into this very checkout, say which one it is with `--release`: the checkout stands on your overlay, and that
is never taken for a release.

1. **Joined beside your files.** The release and your commits are merged as objects of git. When both have changed the same lines, nothing happens. You read
   which files they are and which of your commits it was, and a report with both sides is written. You solve it with your own git and type the command again.
2. **Protected files.** The files of `policy/ring0.toml`, the list *of the release*, keep the harness from harming you. Your own versions of
   them stop the update. `--keep-own-ring0` keeps them, and a person has to say yes to that at a terminal: `--yes` is not enough.
3. **Tried in a folder of its own**, `$APP_HOME/updates/…`: `scripts/setup.sh`, then `scripts/check.sh --full`, then a whole task with the `demo`.
   This fetches the libraries of the release, needs some gigabytes and can take hours. When a check fails, nothing here changes, the exit code is 1,
   and you read which tests it was. What it said stays in that folder until you say yes to an update again. A program that the checks started and that still runs after them is ended. When nothing proves that it came from there, because nobody can read the environment of some programs of macOS, it is left alone and the
   answer names its number.
   Ctrl-C ends what was started, and so does closing the window. When the command itself was killed, a check can go on alone until the next `overlay update` ends it.
   **These programs of the release run as you, and nothing holds them back.** Your keys are not in their environment, and the harness inside of the trial
   has a home of its own. But they can read and write every file that you can, also `$APP_HOME`, and they can use the network. So say yes only to a
   release from a place that you trust. The question says that too.
4. **The change of your files.** Only now, in one go of a few seconds, with a journal. Ctrl-C waits until it is through. When the program is killed in
   that moment, the next `overlay` command finishes the change or takes it back, and says so. A file that you save in the middle is never written over:
   it stays as you have written it, and everything else goes back. When it stands where a folder was, the files of that folder cannot come back: they are named, and git has them. Something that git does not hold and that stands where a new file would come is
   named before the checks begin. When a run of the harness works at the moment in which the checks end, the command waits for it, for an hour at most.
5. **The kernel that runs is still the one from before.** The command says how you build and start the one that belongs to the files of now.

`back` brings the state before the last update. The last three are kept. What you have done since then is not lost: it stays below a name of git that the
command says (`refs/harness/left/…`), until you delete that name yourself. It also works when the new version does not start.

### When the program was killed while your files changed

This is about `kill -9` or a power cut inside of those few seconds. `sisyphus overlay` puts it in order. It starts out of the files that were half changed,
though, so it can happen that it does not start any more. Then your own git helps, in the checkout:

<!-- check: reason it throws away what is not committed in your checkout -->
```sh
git switch --force overlay
sisyphus overlay                 # ends what is left, and says what it was
```

That throws away what was not committed, and an update begins only when there is nothing like that. After `overlay begin` you do not need it: that command
changes no file, so `sisyphus overlay` starts. When you go to another branch instead, you stay there, and its files stay as they are.

The folder `.harness-switch` in the checkout and `$APP_HOME/state/overlay-switch.json` belong to the change. The command removes both. When only the folder
is there, another home of the harness has begun the change, and every command here says so. When that home does not exist any more, bring the files back with
`git switch --force overlay` and delete the folder.

## A change for the public project

<!-- check: help it writes a folder with your changes, and wants a name for them -->
```sh
sisyphus overlay export --all --to ../for-the-project
sisyphus overlay export CHANGE --to ../for-the-project --name "A. Contributor" --mail contributor@example.org
```

It writes a new folder and nothing else: one patch for each change, `READ-ME.md` with the two git commands that put them into a clone of the project,
and for a change of the harness the report of its trial. Sending it is up to you.

**What is taken away without a word:** who made the commit and when (every one gets the name that you say and the day at 00:00 UTC), your branches, notes
and signatures, the lines at the end of a message, and what the change was measured with. The name that git has here is never used by itself.
A name may have at most 60 letters, or 30 Greek ones, and no `@`: `git am` would write the address in its place
([source](../../python/harness_evolve/overlay/export/leave.py)).

**What stops it.** Everything that would leave is read: every file as it would be after each single commit, names of files, links, messages, reports,
and what is inside of archives, office files, notebooks and pictures. When something is found there is no folder, the exit code is 1 ([the codes](../../packages/cli/src/exit.ts)), and you read the file, the line and
the kind. For something in a message you read the commit too. A database that this Python cannot open in memory counts as unreadable, which is named like a damaged file. The word itself is never shown, because such a report is soon pasted somewhere. A title or a path with it in it is shown as `•••`, and your home folder as `~`.

| It looks for | From where it knows it |
| --- | --- |
| your names, your home folder, your computer | this computer |
| your names and addresses in git | the settings of git, and your own commits |
| the site behind your mail address (`git.my-company.gr`) | the same address. The sites where everybody has an address, such as Gmail, are not looked for, and neither is one that stands in the public release |
| your projects and the titles of your notes | the kernel and your notes. What stands in the public release too is counted and not looked for. The kernel gives the 500 newest conversations: when you have more, the answer says that older projects were not looked for |
| the secrets that you have stored | the kernel. This program never sees them |
| your own words | `$APP_HOME/config/private-words.toml` |
| keys, tokens, mail addresses, phone numbers, folders of people | the rules of the project itself, `policy/private-scan.toml` |

A Greek name is also looked for as a passport writes it in Latin letters. `ay` and `ae` are read both as `αι` and as `αυ`, so `Ayvalioti` and `Michaelidou` are found. So are a `x` for `χ`
with a `h` for `η` (`Mixahlidou`), a `ye` for `γε` (`Karayeorgou`), a `dh` for `δ` (`Dhimitriou`), and the older spellings `Demetriou`, `Hadjigeorgiou`, `Lambrou` and `Ghikas`.
When git has your name in Latin letters, the Greek one is looked for from it in the same way.

It finds them in Greek and in Latin letters, with and without accents, written as they sound (Γιάννης, Giannis, Yiannis) or as people type Greek on a Latin
keyboard (8anashs), in every case (του Γιάννη), one of two family names alone, with something right beside it (`giannis2024`), with letters that only look the
same, with signs in them that nobody sees, over a line end, in the old encodings of Windows, DOS and Mac, also when somebody has saved them with the wrong one
(`Êáñáôæ…`), and as a program writes them: `%`-signs, base64, hexadecimal, HTML, JSON in JSON, a mail, RTF, CSS, LaTeX, Markdown, the address of a site. A file that stands in a text as base64 or as hexadecimal, on one line or on many (a notebook, a copy of a database, RTF), is opened. In a database
each value is read for itself. An account that is made of the first letter of one name and of the other name (`gpapadopoulos`) is found too.

What it cannot read counts as found, also when it is small: a PDF, an encrypted file, a key, a 7z or zstd archive, a WOFF2 font, a film, a document of Pages, Numbers or Keynote, a table in Parquet, Avro, Arrow or HDF5, something too large,
a line that is wrapped in too many ways, something packed in the middle of another file, a patch of git for a file that is no text. Put it into your change as plain text or without a password. If you have looked at it yourself, let it out in your list.

**What no program finds.** Read everything yourself before you send it. The command says this too, before the two commands:

- a first name alone, a nickname, people who stand in none of your notes, projects or lists
- a name, an account or a project of fewer than five letters. In your own list a short word is looked for, and in a font, a picture or a program
  from four letters on: three letters stand there by chance
- a street, the number of a bank account, of an identity card or of a tax office
- a name that is written backwards, with spaces between its letters, or in a secret writing (ROT13, UTF-7, uuencode, base32, base85)
- a name as a list of numbers, as a program or a dump writes its bytes (`71, 105, 97, …`, `0x47, 0x69, …`)
- a name with something in the middle of it: a hyphen, the end of a cell of a table, two strings of a program that are put together
- a Greek name that was typed with the keyboard set to English, or in Cyrillic letters
- a name that somebody has saved with the wrong letters twice, or with those of an old DOS or Mac. With the ones of Windows (`Êáñáôæ…`) it is found
- the name of your company or site without its ending: `my-company-prod`, when your address ends in `my-company.gr`. Put it into your own list
- something small that is encrypted and stands as one value in a JSON or YAML file
- the private address of a computer in your home (`192.168.…`)
- what can be seen on a picture or heard in a recording. Their hidden data is read, among it the place where a photo was taken, and the command names each one
  for you to look at

The folder is written beside its place below a hidden name, and it gets its own name when the disk has the very bytes that have passed. Then it is read again,
applied to the release once more, compared, and searched a second time. When that fails it goes, and only this one folder: it is known by its number on the disk,
so one that you have put there meanwhile stays. When the command is killed, the next one removes the hidden folder in the same way.

### Your own list

<!-- check: parse -->
```toml
version = 1
words = ["the name of my cat", "Project Falcon"]

[[allow]]
rule = "owner-data"
path = "docs/thanks.md"
reason = "I want my name to stand there"
```

`rule` is the word in brackets behind a finding, and `path` may have `*` in it. The command shows an entry that fits what it has found, to be copied. What you
let out is named again each time, with your reason. A stored secret cannot be let out.

Is your account called like a first name, `maria` for example? Then every other Maria in your changes is a finding. This lets the name of the account out
everywhere and keeps looking for your full name:

<!-- check: parse -->
```toml
[[allow]]
rule = "owner-data"
kind = "your login name"
path = "*"
reason = "my account is a first name"
```

A name of two or three words that ends like a Greek family name is taken for a person: the family name is then looked for alone too.

### A finding in an old commit

A line that a later commit has removed still leaves with the earlier one. Make that commit anew, or export only the changes without it. The command prints this
with the number of your commit:

<!-- check: reason it opens an editor on a commit of yours -->
```sh
git rebase --interactive --rebase-merges --empty=drop 1a2b3c4d5e^   # a list opens: write `edit` in the place of `pick` before 1a2b3c4d5e
git commit --all --amend                                            # after you have taken it out of the file. Its message opens too
git rebase --continue
```

With more than one such commit write `edit` before each, and do the last two for each. A change that needs another one says so.

"From before your changes" stands there when the overlay has begun on a commit that no tag and no branch from elsewhere has. A patch takes the lines along that
it removes, the ones beside a change and sometimes one from above it, so these are looked at too, and nothing in that commit counts as public. The project does
not have such a commit and cannot use the folder: bring a real release under your overlay first (`overlay update`).

## What does not work yet

- `update` was tried from end to end with small stand-ins for `scripts/setup.sh` and `scripts/check.sh`, because the real ones fetch gigabytes and take hours.
  Everything around them is real: git, the files, the kernel, the `demo`. The first real release will be the first time that all of it runs.
- `back` brings the program and not the records. A new kernel can give the ledger in `$APP_HOME` a form that an old one does not read, and then the old one
  stops with `ERR_SCHEMA_TOO_NEW`. There is no command for that yet. Whoever wants to be safe closes every window of the harness before an update, waits
  the half hour until the kernel has ended, and copies the folder `$APP_HOME`. Before the kernel changes the form of the ledger it lays a copy of it into
  `$APP_HOME/state/backups/`.
- Nothing looks for a new release, and nothing fetches one.
- Two people with one name, a nickname, a customer who stands in no title and in no project: nobody can know those. Put them into your list.
- A finding is a pattern and no judgement. Read the folder before you send it.
- It was tried on macOS. On Linux nobody has looked at it yet.
