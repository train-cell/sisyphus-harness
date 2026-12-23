# Guards: how the kernel holds approvals, limits and switches (M1.2, part B)

Part A (`harness-trust`, see [trust-boundaries](trust-boundaries.md)) decides about one action. This note says how the kernel keeps
the rows behind it, and what the crate `harness-guards` decides about work as a whole.

## Tables beyond Appendix A (migration 2)

- `sealed_approvals`: the exact record of each approval. The seal covers every member, so the record must come back as it was given.
  `pending_approvals` keeps the row that people and runs read. Both change in one transaction, and whichever says "over" is right.
- `approval_tries`: wrong short codes of the last 15 minutes.
- `approval_mark`: one row, a lineage and a count of all changes of approvals (see "A restored backup").
- `trials`: one row for each experiment on a part of the harness, written before it begins.

## A restored backup

A right seal cannot show that a row is old. If a backup of the ledger came back, a yes that was used after the backup would work a second
time. So the count of all changes is also in `state/approvals.mark`, with the lineage of the ledger and the file number of
`ledger.sqlite`. The mark is written before the commit. At each start, before the kernel serves, every open approval ends when the ledger
is behind its mark, has another lineage, is another file, or when the mark is gone or damaged. A crash between the mark and the commit
looks the same, and its open approvals end too: the person is asked once more.

Not seen from inside: a computer or a volume that goes back as a whole, with its files under their old numbers.
