# Guards: how the kernel holds approvals, limits and switches (M1.2, part B)

Part A (`harness-trust`, see [trust-boundaries](trust-boundaries.md)) decides about one action. This note says how the kernel keeps
the rows behind it, and what the crate `harness-guards` decides about work as a whole.

## Tables beyond Appendix A (migration 2)

- `sealed_approvals`: the exact record of each approval. The seal covers every member, so the record must come back as it was given.
  `pending_approvals` keeps the row that people and runs read. Both change in one transaction, and whichever says "over" is right.
- `approval_tries`: wrong short codes of the last 15 minutes.
- `approval_mark`: one row, a lineage and a count of all changes of approvals (see "A restored backup").
- `trials`: one row for each experiment on a part of the harness, written before it begins, with the run that asked for it.
- `run_origins`: where each run comes from, written in the transaction that creates the run and never changed.

## A restored backup

A right seal cannot show that a row is old. If a backup of the ledger came back, a yes that was used after the backup would work a second
time. So the count of all changes is also in `state/approvals.mark`, with the lineage of the ledger and the file number of
`ledger.sqlite`. The mark is written before the commit. At each start, before the kernel serves, every open approval ends when the ledger
is behind its mark, has another lineage, is another file, or when the mark is gone or damaged. A crash between the mark and the commit
looks the same, and its open approvals end too: the person is asked once more.

Not seen from inside: a computer or a volume that goes back as a whole, with its files under their old numbers.

## Where work comes from

Plan §10.6 ignores work of the harness for itself "and all their descendants". A trial therefore names the run that asks for it,
and nothing else: the ledger reads the origin of that run and of every run above it. A client cannot state an origin when it asks
for a trial. It states one only when it creates a run (`run.submit`), once. A run that says nothing has the origin of its parent,
or without a parent the one of its session: `cron` is `cron_run`, `eval` is `eval_run`, everything else is `user`. A run in a session
of an evaluation is work of an evaluation, whatever it said. The kill switch is asked in the same function, so no caller can
begin a trial without it.

## Limits that nobody wrote

`config/limits.json` is read member by member. What it does not name keeps its default, and a provider that does not name a limit
has the one of all providers. Only an explicit `null` lifts a limit. So `{"day": {"max_tokens": 1000000}}` still allows no money.

Costs are what a provider bills. A model on this computer reserves 0 and settles 0.

## Entries of the budget stay

Away mode counts what was spent after a place in the list of entries (`budget::place`), so the list may lose nothing. A trigger
refuses every delete. A later job that has to shorten the list must first replace the place by a number that survives it.
