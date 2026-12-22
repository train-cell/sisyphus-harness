# Evidence ledger

Every claim has one label: `verified-live`, `tested-isolated`, `checked-statically`, `failed`,
`rolled-back` or `pending`. Results on replayed models are `tested-isolated`, never `verified-live`.

| Chunk | Claim | Label | Command | Result | Commit |
| ----- | ----- | ----- | ------- | ------ | ------ |
