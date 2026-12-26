# D74 · The three ends of a code block in the guides

**Context.** The guides show commands and their output. Until now most blocks were only compared with the real `--help`, so a
command that did not run, or printed something else, could stay in a guide unnoticed (plan §16.4). Some commands cannot run
in a check: they need a model, a network, or they change the user's files.

**Decision.** Every code block of a Markdown file in the repository ends in one of three ways, and a block without an end
fails the runner:

- **run**: the command runs in a temporary home, without a model and without the network, and the output is compared with the
  `shows` block directly after it (line by line, in order; for JSON, the shown value must be part of the output). The block may
  set its own time limit with `timeout=S`.
- **checked**: the block is checked only for its form: a command against the real `--help` (`help`), a settings file
  against its schema (`schema`), or a data block against its parser (`parse`).
- **reason**: a comment above the block says why it is not run or checked, for example that it needs a model that the check does
  not have.

**Consequences.** A guide that shows the output of a command shows what the program prints today, and a change of the output
breaks the check. A command that needs a model or a network cannot be run in a check; it has a reason, and the runner counts
these. The demo is a checked block, because its temporary home needs a short path for its socket (ERR_SOCKET_PATH).
