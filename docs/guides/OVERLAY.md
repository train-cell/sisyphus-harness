# Your own version of the harness, new releases under it, and changes that leave

Sooner or later your copy of the program is not the one of the release any more: you have changed a line yourself, or you have accepted a repair that
the harness wrote for itself ([CORE-CHANGES.md](CORE-CHANGES.md)). This guide says where such changes live, how a new release comes under them, how you
get back when it was a mistake, and how a change leaves for the public project without anything private in it (plan §10.8, §16.2). It says what the
program does today, and what does not work yet stands at the end.

**The harness never writes to a branch by itself, and it sends nothing.** Each step here is a command that you type. It first shows what would happen
and asks. `--yes` is the yes for a script; without a person and without `--yes` nothing happens and the exit code is 3.

## The overlay

A local git branch with the name `overlay`, in the checkout out of which the program runs. It begins at a release, and every commit after that is yours.

```sh
sisyphus overlay                 # where it stands: the release, your changes, what waits
sisyphus overlay begin           # makes the branch. Your other branches stay as they are
sisyphus overlay take CHANGE     # puts an accepted change on it, as one commit
sisyphus overlay drop CHANGE     # takes it back with a new commit
```

- `begin` names what is not committed yet and stops. `--with-edits` puts it into a first commit, "Manual changes". When you have commits of your own
  already, `--release COMMIT` says where you come from.
- `take` wants three things: the gate has accepted the change, you have said yes to it (`evolve approve`), and the program is still the one that it was
  measured with. Afterwards the record of the harness says that the change is in use.
- `drop` leaves alone what came later. When later changes are in the same lines, nothing happens and the files are named.
- No command here works while a run uses the files, while something is not committed, or while git is in the middle of something else.

## A new release

```sh
sisyphus overlay update --from PATH [--release NAME]
sisyphus overlay back
```

`PATH` is a folder with a repository of the project on this computer, or a file of `git bundle`. The command opens no address: get the release with your
own git first. Only its commits and files come in. No tag, no branch and no setting of that folder does, and nothing that it names is started.

1. **Joined beside your files.** The release and your commits are merged as objects of git. When both have changed the same lines, nothing happens. You read
   which files they are and which of your commits it was, and a report with both sides is written. You solve it with your own git and type the command again.
2. **Protected files.** The files of `policy/ring0.toml`, the list *of the release*, keep the harness from harming you. Your own versions of
   them stop the update. `--keep-own-ring0` keeps them, and a person has to say yes to that at a terminal: `--yes` is not enough.
3. **Tried in a folder of its own**, `$APP_HOME/updates/…`: `scripts/setup.sh`, then `scripts/check.sh --full`, then a whole task with the `demo`.
   Your keys are not in its environment, and it has a home of its own. This fetches the libraries of the release, needs some gigabytes and can
   take hours. When a check fails, nothing here changes, the exit code is 1, and you read which tests it was.
4. **The change of your files.** Only now, all at once, with a journal. A program that is killed at any point leaves the old state or the new one: the
   next `overlay` command finishes it or takes it back, and says so. A file that you save in the middle is never written over.
5. **The kernel that runs is still the old one.** The command says how you build and start the new one.

`back` brings the state before the last update. The last three are kept. What you have done since then is not lost: it stays below a name of git that the
command says. It also works when the new version does not start.

## A change for the public project

```sh
sisyphus overlay export --all --to ../for-the-project
sisyphus overlay export CHANGE --to ../for-the-project --name "A. Contributor" --mail contributor@example.org
```

It writes a new folder and nothing else: one patch for each change, `READ-ME.md` with the two git commands that put them into a clone of the project,
and for a change of the harness the report of its trial. Sending it is up to you.

**What is taken away without a word:** who made the commit and when (every one gets the name that you say and the day at 00:00 UTC), your branches, notes
and signatures, the lines at the end of a message, and what the change was measured with. The name that git has here is never used by itself.
A name may have at most 60 letters, or 30 Greek ones, and no `@`: `git am` would write the address in its place.

**What stops it.** Everything that would leave is read: every file as it would be after each single commit, names of files, links, messages, reports,
and what is inside of archives, office files, notebooks and pictures. When something is found there is no folder, the exit code is 1, and you read the file, the line and
the kind. The word itself is never shown, because such a report is soon pasted somewhere.

| It looks for | From where it knows it |
| --- | --- |
| your names, your home folder, your computer | this computer |
| your names and addresses in git | the settings of git, and your own commits |
| your projects and the titles of your notes | the kernel and your notes. What stands in the public release too is counted and not looked for |
| the secrets that you have stored | the kernel. This program never sees them |
| your own words | `$APP_HOME/config/private-words.toml` |
| keys, tokens, mail addresses, phone numbers, folders of people | the rules of the project itself, `policy/private-scan.toml` |

It finds them in Greek and in Latin letters, with and without accents, written as they sound (Γιάννης, Giannis, Yiannis), with letters that only look
the same, with signs in them that nobody sees, over a line end, and as `%`-signs, base64, hexadecimal, HTML or JSON.

What it cannot read counts as found: a PDF, an encrypted file, a 7z archive, something too large. Pictures are read for their hidden data, among
it the place where a photo was taken. **What can be seen on a picture nobody reads**, so the command names each one for you to look at.

After it was written, the folder is read from the disk, applied to the release once more, compared, and searched a second time.

### Your own list

```toml
version = 1
words = ["the name of my cat", "Project Falcon"]

[[allow]]
rule = "owner-data"
path = "docs/thanks.md"
reason = "I want my name to stand there"
```

`rule` is the word in brackets behind a finding. What you let out is named again each time, with your reason. A stored secret cannot be let out.

### A finding in an old commit

A line that a later commit has removed still leaves with the earlier one. Make that commit anew with your own git, or export only the changes without it.
A change that needs another one says so.

## What does not work yet

- `update` was tried from end to end with small stand-ins for `scripts/setup.sh` and `scripts/check.sh`, because the real ones fetch gigabytes and take hours.
  Everything around them is real: git, the files, the kernel, the `demo`. The first real release will be the first time that all of it runs.
- Nothing looks for a new release, and nothing fetches one.
- Two people with one name, a nickname, a customer who stands in no title and in no project: nobody can know those. Put them into your list.
- A finding is a pattern and no judgement. Read the folder before you send it.
- It was tried on macOS. On Linux nobody has looked at it yet.
