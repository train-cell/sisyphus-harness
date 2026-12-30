# D74 · The three ends of a code block in the guides

**Context.** The guides show commands and their output. Until now most blocks were only compared with the real `--help`, so a
command that did not run, or printed something else, could stay in a guide unnoticed (plan §16.4). Some commands cannot run
in a check: they need a model, a network, or they change the user's files.

**Decision.** Every code block of a Markdown file in the repository ends in one of three ways, and a block without an end
fails the runner:

- **run**: the command runs in a temporary home, without a model and without the network, and the output is compared with the
  `shows` block directly after it (line by line, in order; for JSON, the shown value must be part of the output). The block may
  set its own time limit with `timeout=S`, name the exit code that it expects with `exit=N`, and start in the folder of the
  repository with `at=checkout`. A `…` in a shown line stands for what differs from run to run.
- **checked**: the block is checked only for its form: a command (`help`, with the reason why it is not run), a settings file
  against its schema (`schema`), or a data block against its parser (`parse`). The program itself reads each command, and each option has to
  stand in its `--help`.
- **reason**: a comment above the block says why it is not run or checked, for example that it needs a network that the check does
  not have. A block that has commands of the program alone may not end this way, because `help` says more about it.

None of the three can be left out quietly. A fence that the runner cannot read (`~~~`, four backquotes, inside a list or a quote), a language that it does not
know, a `shows` that any output would fit, and a time limit above 900 seconds are errors.

The end stands in a comment above the block. Two files cannot carry such a comment: a program writes `docs/BENCHMARKS.md`, and the README of
the kernel belongs to the protected core. Their ends are in `docs/guides/check/ends.toml`, and an entry there that fits no block fails the runner.

**What a block can do.** Anybody may propose a change of a guide, and the runner does what stands in it. So a block that runs gets the kernel for tests, which keeps
keys in memory, and on a Mac a wall of the system (`docs/guides/check/doc_check/wall.py`): it writes into its own home alone, reads nothing in the home of the person but the
checkout and the tools, and reaches no other computer and no keychain. What works on after a block is ended when it is surely ours, else named, and the block fails.
The wall has two holes. `ps`, `top`, `sandbox-exec` and the helper with which `sshd` looks at a key start outside of it (D374), because they do not
work inside. And it can write into the private folders of other kernels (`harness-box-…`), because the kernel needs it. On Linux there is no wall. So a changed guide is read before it is run.

**Consequences.** A guide that shows the output of a command shows what the program prints today, and a change of the output
breaks the check. A command that needs a model or a network cannot be run in a check; it has a reason, and the runner counts
these. The temporary home of a block has a short path, because the program opens a
socket in it and refuses a path that is too long (ERR_SOCKET_PATH).
