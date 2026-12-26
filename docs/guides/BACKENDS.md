# Backends: a command in a container, or on another computer

A command of a run works in the sandbox: it sees the project, has no network and finds the programs of the system. Two other places can be
added: a Docker container, for a program that is not on this computer, and a folder on another computer over SSH. Both are off. This guide
says how to switch them on, what they hold and what they do not hold. The editor protocol is in [ACP.md](ACP.md), the browser in
[BROWSER.md](BROWSER.md). The decision is D71 in [DECISIONS.md](../DECISIONS.md).

## What is the same for both

- **You name the places, the model names one of them.** A place is stored with `sisyphus places add`, over the connection of the owner only.
  The model says the name of the place, a program with its words, a folder and a time. It never says which image, which computer, which user
  or which limits.
- **You are asked about every single command**, and you read where it runs. No `--yes`, no automatic review and no rule answers for you. The
  yes is for this command in this place as it is now: when you change the place, the next command needs a new yes.
- **Only a run that you lead has a way there.** A plan, a trial, a job of the clock, a job in the background and a helper of another run have
  none.
- **It is off twice.** The kernel refuses a place while its flag is off, and a run gets the tool only when the flag is on and a place of this
  kind is stored. The text that a model reads at the beginning is the same in every case: it finds the tool with `tool_search`. That
  search comes with the flag `tools.deferral`. Without that flag the tool stands beside the others in the list of tools.
- The output goes the way of every command: secrets are taken out, it is stored, and the record of the run has the command with its outcome.

```bash
sisyphus places list
sisyphus places remove tests
```

## A container

```bash
docker pull python:3.12-slim                       # you fetch the image; the kernel never downloads anything
docker image inspect --format '{{index .RepoDigests 0}}' python:3.12-slim
sisyphus places add tests --image python@sha256:… --write
sisyphus flags set backend.docker on
```

The kernel writes every word of `docker run` itself. The container has no network, no root, no capabilities and no way to more rights, a disk
that nobody writes, a `/tmp` in memory, and limits for memory, processors, processes and time. It sees the project at `/work` and nothing else
of this computer.

**It is drawn from the same plan as the sandbox.** A file that no command may read (`.env`, keys) is empty in the container too. What a
command may not change (the data of git, what lies outside of the scope of the task, the files of the kernel) is there for reading only.
Without `--write` that is the whole project. Files that no command may make are looked for after the container and put aside, as after a
command here.

**Docker itself stands outside of the sandbox**, because whoever reaches its socket has this computer. So the program and the socket come from
a short list of usual places, or from the entry of the place, and never from the `PATH` or out of the project. Docker is started without your
settings, contexts and passwords. The usual sockets are `/var/run/docker.sock` and `/run/docker.sock`. When yours lies in your home folder,
name it: `--socket "$HOME/.docker/run/docker.sock"`.

**The container goes with its command:** at its end, when you stop it, when its time is over, when it writes too much, and when the program that
asked for it is gone. Its name is written down before it starts. When the kernel is killed, a small program beside it removes the container. When
that one is killed too, the next start of the kernel does it. Only containers with the label of this home are ever removed.

| You read | What to do |
|---|---|
| Docker is not installed, or not running | start Docker, or name `--program` and `--socket` in the entry |
| Docker does not answer | the daemon has not answered within five seconds; look at Docker |
| the image is not on this computer | the message has the `docker pull` for it |
| nobody knows whether the container has ended | Docker did not say that it is gone. The kernel goes on trying, and `docker ps` shows it by its name |

## Another computer

```bash
ssh-keyscan -t ed25519 build.example.com           # compare it with the key that you read on that computer itself
sisyphus places add build-box --host build.example.com --user builder --folder /srv/app --host-key "ssh-ed25519 AAAA…"
sisyphus flags set backend.ssh on
```

`places add` makes a key for this one place and prints its public half. Add that line to `~/.ssh/authorized_keys` of the user over there. The
private half stays in the folder of the kernel and is never shown. With `--key FILE` you give one that you have made (without a password).

**What holds a command there is the user, and nothing of ours.** It begins in the folder of the place, and from there it can go wherever the user
can go: it can read, change and send everything that this user can. The question says so each time. So give it a user of its own, on a
computer or in a virtual machine that you can lose. Root is refused, and so is a home folder as a whole.

**What this side holds:**

- `ssh` runs inside the sandbox. It sees no project, no folder of keys and no settings of yours, and asks no agent.
- Its one way out is a relay of the kernel that knows one address. The kernel asks for the address once and writes it into the record of the
  command. An address of this computer or of a private network is refused, unless the entry says `--nearby`.
- Only the one host key of the entry counts. Another key ends the call before anything begins, and nothing here ever accepts a new one.
- There is no password, no forwarding of ports, agents or screens, and no shared connection.
- Only the variables that the entry names go along, with the values of `config/sandbox.json`.

**The end of a command there.** A small `sh` of ours starts the command in a group of processes and ends the group when the line to this
computer closes: at the end, at a stop, when the time is over, when the kernel is killed or when this computer is gone. First it asks, and five
seconds later it kills. **A program that leaves its group stays there**, for example one that is started with `setsid` or by `at`. Nobody here can
find it again. That computer needs `/bin/sh`, `sleep`, `env` and `printf`, and `setsid` when its `sh` has no job control (Linux with `dash`).

| You read | What to do |
|---|---|
| another key than the one in the entry | somebody has changed the computer, or it is another one. Look there yourself; only then store the place again |
| the other computer does not accept the key | add the public half that `places list` shows |
| does not answer, nobody knows the computer | look at its name, its port and the network |
| leads to this computer or one nearby | store the place with `--nearby` when that is what you want |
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
127.0.0.1 with keys of their own.
