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
- **checked**: the block is checked only for its form: a command against the real `--help` (`help`, with the reason why it is not run), a settings file
  against its schema (`schema`), or a data block against its parser (`parse`).
- **reason**: a comment above the block says why it is not run or checked, for example that it needs a model that the check does
  not have.

The end stands in a comment above the block. Two files cannot carry such a comment: a program writes `docs/BENCHMARKS.md`, and the README of
the kernel belongs to the protected core. Their ends are in `docs/guides/check/ends.toml`, and an entry there that fits no block fails the runner.

**Consequences.** A guide that shows the output of a command shows what the program prints today, and a change of the output
breaks the check. A command that needs a model or a network cannot be run in a check; it has a reason, and the runner counts
these. The temporary home of a block has a short path, because the program opens a
socket in it and refuses a path that is too long (ERR_SOCKET_PATH).
