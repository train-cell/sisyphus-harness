# Evidence ledger

Every claim has one label: `verified-live`, `tested-isolated`, `checked-statically`, `failed`,
`rolled-back` or `pending`. Results on replayed models are `tested-isolated`, never `verified-live`.

| Chunk | Claim | Label | Command | Result | Commit |
| ----- | ----- | ----- | ------- | ------ | ------ |
| M0.1 | Repository, policies, one check command, plan trace and landing tools | tested-isolated | `scripts/check.sh --full` | 16 steps passed, 5 not applicable, 536 tests passed | 65ff4744988c |
