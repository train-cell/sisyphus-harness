# Backends: a command in a container, or on another computer

A command of a run works in the sandbox: it sees the project, has no network and finds the programs of the system. Two other places can be
added: a Docker container, for a program that is not on this computer, and a folder on another computer over SSH. Both are off. This guide
says how to switch them on, what they hold and what they do not hold. The editor protocol is in [ACP.md](ACP.md), the browser in
[BROWSER.md](BROWSER.md). Why it is so stands in [the decisions](../DECISIONS.md), number `D71`.

## What is the same for both

- **You name the places, the model names one of them.** A place is stored with `sisyphus places add`, over the connection of the owner only.
  The model says the name of the place, a program with its words, a folder and a time. It never says which image, which computer, which user
  or which limits.
- **You are asked about every single command**, and you read where it runs. No `--yes`, no automatic review and no rule answers for you. The
  yes is for this command in this place as it is now: when you change the place, the next command needs a new yes. A phone that you let answer
  for you may say yes to a container, and never to another computer.
- **Only a run that you lead has a way there.** A plan, a trial, a job of the clock, a job in the background and a helper of another run have
  none.
- **It is off twice.** The kernel refuses a place while its flag is off, and a run gets the tool only when the flag is on and a place of this
  kind is stored. With the flag `tools.deferral` the beginning of a run stays the same byte for byte, and the model finds the tool
  with `tool_search`. Without that flag there is no search, so the tool stands beside the others in the list of tools that a model gets at once.
- The output goes the way of every command: secrets are taken out, it is stored, and the record of the run has the command with its outcome.

<!-- check: run -->
```bash
sisyphus places list
```

<!-- check: help there is no place in a new home -->
```bash
sisyphus places remove tests
```

## A container

<!-- check: reason it needs Docker, and the first line downloads an image -->
```bash
docker pull python:3.12-slim                       # you fetch the image; the kernel never downloads anything
docker image inspect --format '{{index .RepoDigests 0}}' python:3.12-slim
```

<!-- check: help the digest is the one that Docker has shown to you -->
```bash
sisyphus places add tests --image python@sha256:… --write
sisyphus flags set backend.docker on
```

The kernel writes every word of `docker run` itself. The container has no network, no root, no capabilities and no way to more rights, a disk
that nobody writes, a `/tmp` in memory, and limits for memory, processors, processes, open files, the size of a file and
time. A health check of the image does not run. It sees the project at `/work` and no other file of
this computer. What a system tells each of its programs, such as its version, its memory and its load, a container can read too. On Linux a socket
that a program of yours has put into the project can be reached from it, as from a command there.

**It is drawn from the same plan as the sandbox.** A file that no command may read (`.env`, keys) is empty in the container too. What a
command may not change (the data of git, what lies outside of the scope of the task, the files of the kernel) is there for reading only.
Without `--write` that is the whole project. Files that no command may make are looked for after the container and put aside, as after a
command here. An image that names a `VOLUME` has a folder more in which its command can write. It goes with the container.

**On a Mac a folder with a closed place comes in one by one.** The disk of a Mac takes `.ENV` for `.env` and `.GIT` for `.git`, and Docker, which
runs in a computer of its own there, does not know that. So such a folder, and each one above it, is an empty folder in the container, with
every open file and folder in it by its own name. You notice three things. Nothing new can be made in it: with `--write` in a project with
`.git`, a new file at the top of the project is refused, and one in `src` is not. A program that saves a file by putting a new one in its
place cannot do that there. A link that lies in it is missing. More than a thousand such places refuse the command.

**A container and a command that can change the project do not run at the same time.** Docker opens each place by its name, a moment after the
kernel has looked at it, and such a command could lead that name out of the project meanwhile. The one that comes second is told to come again,
and its yes is not used up. This holds for the commands of one kernel that runs. A program that you start yourself is not known to it, and neither
is a kernel with another folder. When a kernel was killed, the next one does not know what is still being ended, so for a moment the two can meet.

**Docker itself stands outside of the sandbox**, because whoever reaches its socket has this computer. So the program and the socket come from
a short list of usual places, or from the entry of the place, and never from the `PATH` or out of the project. Both have to belong to you or to
the system, and a program that others can change is not started. The folders on the way to it count too, up to the top, and so do those of a link
that leads to it: nobody else may own one of them, and not everybody may write there. A folder in which a group may write is fine, as Homebrew and
`/Applications` have it: that group is the administrators, who can do everything on this computer anyway. Docker is started without your
settings, contexts and passwords. The usual sockets are `/var/run/docker.sock` and `/run/docker.sock`. When yours lies in your home folder,
name it: `--socket "$HOME/.docker/run/docker.sock"`.

**The container goes with its command:** at its end, when you stop it, when its time is over, when it writes too much, and when the program that
asked for it is gone. Its name is written down before it starts. When the kernel is killed, a small program beside it removes the container. When
that one is killed too, the next start of the kernel does it. Only containers with the label of this home are ever removed. The label is made
from the place of the folder of the kernel, and it stands in the record too, so a folder that you move still finds its own. The record also has the
place where it was written, so a copy of that folder leaves the containers of the first one alone. When you move the folder and leave a link in its
old place, that is no copy. While nobody can look into the old place, the container stays, and the next start looks again.
The log of the kernel (`logs/kernel.log`) names such a container and says how you remove it. A `docker run` that was stopped while Docker
was still making its container can leave one that never starts, when Docker needs more than two seconds longer for it. `docker ps --all` shows it.

| You read | What to do |
|---|---|
| Docker is not installed, or not running | start Docker, or name `--program` and `--socket` in the entry |
| Docker does not answer | the daemon has not answered within five seconds; look at Docker |
| the command has not begun in a container | the program of Docker was there a moment before and does not start any more; nothing was run |
| the image is not on this computer | the message has the `docker pull` for it |
| `--image` takes an image by its digest | a tag can be another program tomorrow; the message has the command of Docker that shows the digest of an image that was pulled |
| a place of this name is stored already | nothing was changed; `sisyphus places remove NAME` takes the old one away |
| nobody knows whether the container has ended | Docker did not say that it is gone. The kernel goes on trying for ten minutes and again at its next start, and `docker ps` shows it by its name |
| a command that can change this project still runs | wait for its end or stop it, also a job in the background |
| others can change the program of Docker | look at the rights of the program and of every folder on the way to it |

## Another computer

<!-- check: reason it asks another computer over the network -->
```bash
ssh-keyscan -t ed25519 build.example.com           # compare it with the key that you read on that computer itself
```

<!-- check: help the key is the one of your other computer -->
```bash
sisyphus places add build-box --host build.example.com --user builder --folder /srv/app --host-key "ssh-ed25519 AAAA…"
sisyphus flags set backend.ssh on
```

`places add` makes a key for this one place and prints its public half. Add that line to `~/.ssh/authorized_keys` of the user over there. The
private half stays in the folder of the kernel and is never shown. With `--key FILE` you give one that you have made (without a password).

**What holds a command there is the user, and nothing of ours.** It begins in the folder of the place, and from there it can go wherever the user
can go: it can read, change and send everything that this user can. The question says so each time. So give it a user of its own, on a
computer or in a virtual machine that you can lose. Root is refused, and so is a home folder as a whole.

With `--local-only` a run has no other computer, because the words of a command leave this one, and it says so in one line. The word holds for the
whole conversation, until you name a model on another computer (`--model`). A container stays: it is on this computer and has no network.

**What this side holds:**

- `ssh` runs inside the sandbox. It sees no project, no folder of keys and no settings of yours, and asks no agent.
- Its one way out is a relay of the kernel that knows one address. The kernel asks for the address once and writes it into the record of the
  command. An address of this computer or of a private network is refused, unless the entry says `--nearby`.
- You are asked before the address is looked up, so the question has the name and the record has the address. What makes it the right computer
  is its host key and not its address.
- Another program of yours could take the one connection of the relay before `ssh` does. It gets a line to that computer that it could open
  itself, and no key. Your command then does not begin.
- Only the one host key of the entry counts. Another key ends the call before anything begins, and nothing here ever accepts a new one.
- There is no password, no forwarding of ports, agents or screens, and no shared connection.
- Only the variables that the entry names go along, with the values of `config/sandbox.json`. The names come from a short list (`LANG`, `TZ`,
  `CI`, colours). While the command runs, every user of both computers can read its words and these values in the list of programs. So no
  secret belongs in either.
- `ssh` reads the key from a copy in a private folder of this one command. Only you can read it, and it goes as soon as the other computer has
  answered. When the kernel is killed in that moment, a small program beside it removes the copy on a Mac, and when that one is killed too, the
  next start of the kernel does. On Linux nobody does, and the copy stays in the folder for temporary files until you or the system empty it.

**The end of a command there.** A small `sh` of ours starts the command in a group of processes and ends the group when the line to this
computer closes: at the end, at a stop, when the time is over, when the kernel is killed or when this computer is gone. First it asks, and five
seconds later it kills. **A program that leaves its group stays there**, for example one that is started with `setsid` or by `at`. Nobody here can
find it again. A command cannot say that it has ended while it goes on: the word for that is a random one that stands in the words of no program.
Whoever can read the memory of the programs of that user could still find it. When the command has ended, the kernel waits until nothing has come for
two seconds, and never longer than thirty: a slow line still brings the rest of the output, and a program that stayed there holds it open. Then it
cuts the line, and at once when you stop the command or its time is over meanwhile. The answer has the code of the command and says that the line was
cut. That computer needs `/bin/sh`, `sleep`, `env` and `printf`, and `setsid` when its `sh` has no job control (Linux with `dash`).

| You read | What to do |
|---|---|
| another key than the one in the entry | somebody has changed the computer, or it is another one. Look there yourself; only then store the place again |
| the other computer does not accept the key | add the public half that `places list` shows |
| does not answer, nobody knows the computer | look at its name, its port and the network |
| leads to this computer or one nearby | store the place with `--nearby` when that is what you want |
| something may still run there, or the last part of the output is missing | the command has ended, and its line was still open. Look there for a program that it has started. For long output let it write into a file there |
| nobody knows whether the command has ended | the line broke while it ran. The script over there ends the command when it sees that too |

The switch `local_only` of a task is about the models. It does not close a place, because you have said yes to this very command.

## For developers

| What | Where |
|---|---|
| contract of a place | `schemas/place.schema.json` |
| refusals and words, one table of cases for the kernel and the organs | `evals/contracts/places/*.json` |
| what a place may be, and the words for `ssh` | `crates/harness-trust/src/place/` |
| the words of `docker run`, its client, its holder | `crates/harness-trust/src/sandbox/container.rs`, `client.rs`, `holder.rs` |
| `ssh` behind the wall, the relay, the talk with the other side | `crates/harness-trust/src/sandbox/ssh.rs`, `relay.rs`, `courier.rs` |
| the methods | `crates/harness-kernel/src/methods/place_list.rs`, `place_run.rs` |
| the tools | `packages/backends/src/`, `packages/cli/src/work/place-tools.ts` |
| the organs that the conformance kit judges | `packages/backends/organ/docker`, `packages/backends/organ/ssh` |

The organs start nothing. They hold the same decisions in the form that the kit can judge, and a test keeps their answers equal to those of the
kernel.

**What the tests show, and what they do not.** `docker` is played by a stand-in (`crates/harness-trust/tests/stand-ins/docker`) with a daemon that
goes on when its client is killed, hangs, is away, has no image or comes late. It shows that the kernel asks for the right things and cleans
up. It cannot show what Docker itself holds, so the run with a real Docker is still to be done. For `ssh` the tests start a real `sshd` on
127.0.0.1 with keys of their own. The script for the other side was read by `sh`, `bash`, `zsh`, `dash`, `ksh`, `csh` and `tcsh` of macOS as the
shell of the user. `fish` and a Linux were not there.
