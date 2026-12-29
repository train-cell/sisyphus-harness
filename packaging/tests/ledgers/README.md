# Ledgers of older builds

Each `TAG.sqlite.gz` is the file `state/ledger.sqlite` that the kernel of the tag `TAG` has written in a new home, packed with gzip.
`test_older_ledgers.py` upgrades each of them with the program of today, so a migration that loses something is red on every check.

`ledgers.json` names for each one the commit of the tag, the newest migration in it and the SHA-256 of the unpacked file. The test compares
the sum first: a ledger here is never changed by hand, and never made again for a tag that is there already.

What is in them: three conversations, three runs with a goal in Greek, and three questions for a command (`make open`, `make yes`, `make no`), one
without an answer, one with a yes and one with a no. There is no person, no computer and no real path in them, and the key of their approvals
went with the home in which they were made.

To add the ledger of a new tag:

<!-- check: reason it builds the kernel of an older tag, which takes minutes -->
```bash
git archive TAG | tar -x -C EMPTY_FOLDER
(cd EMPTY_FOLDER && cargo build --offline --locked -p harness-kernel --bin harness-kernel)
.venv/bin/python packaging/tests/ledgers/make.py PATH_OF_THAT_KERNEL TAG
```

Give that build a target folder of its own: cargo looks at times and not at contents, so two versions of one crate in one target folder can
come out as the same program.
