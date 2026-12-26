# Traces of a turn

A trace shows what one run did, turn by turn: how long each model request took, which tools ran, what the hooks
decided, and what the context held. It is written by the program into the local ledger, and it stays on this computer.

## What is recorded

One run is one trace. Its ID is the run ID. Times are nanoseconds from the start of the run in the record, so a
worker that takes the run over goes on in the same trace.

- `harness.turn`: one model request of the run and the work that follows it. It has no parent. It begins before the
  context of the request is assembled, so the spans of the context lie inside it. Its attributes are the turn number,
  the session, the origin of the run (`origin_id`), the surface, the project, and `language_mix`: the shares of Greek
  and Latin letters in the goal (no words). It also says `lost_spans`: how many spans of this run were not stored.
  The last turn of a run carries the final count.
- `harness.tokenizer.count`: one per request. It has the model, the tokenizer profile, `predicted_tokens` (the
  system prompt and the history, as counted) and `method`: `exact`, or `estimated` when any part was an estimate or
  a bound.
- `harness.context.append`: one per request, with the tokens of its slots: `system_tokens`, `history_tokens` and
  `total_tokens`.
- `harness.compaction`: one per compaction, from its one result. It has the outcome, the code of a refusal, the
  `trigger` (`window`, `background`, or `asked` when the person wanted it), `trigger_ratio`, `before_tokens`, `after_tokens`, `handoff_id`,
  `recall_verified` (the pinned fields matched after it) and `summary_model_asked`.
- `harness.llm.call`: one attempt of a model request. It names its turn as parent. It has the provider and the
  model, `ttft_ms` (from the start of the attempt to its first piece), `decode_tps` (from the first piece to the
  last one), the prompt, cached and completion tokens, the finish reason as the provider gives it, and
  `drift_pct` (how far the predicted input tokens were from the reported ones).
- `harness.tool.exec`: one tool call. It names its turn as parent. It has the tool name, its class, the sizes of
  its output and of the part the model got, the evidence handle when the whole output was kept, and the code of a
  failure.
- `harness.hook.exec`: one run of a hook. A hook around a tool call names the span of that call as its parent. A
  hook of a turn names the turn, and a hook before the first request names the run.

A number that nobody measured is `null`, never `0`. For example, a provider that reports no cached tokens gives
`cached_tokens: null`, and a turn with one piece of text has `decode_tps: null`.

The numbers of `/metrics` come from these spans (`metricsOf` in `packages/runtime/src/trace/metrics.ts`):

- `harness_turns_total` counts each turn number once, so a turn that a second worker begins again counts once.
- `harness_tokenizer_mape_ratio` is the mean of the error of each counted request against the prompt tokens the
  provider reported for the same turn. Null: nothing measured yet, when no turn has both.
- `harness_compaction_recall_ratio` is the share of compactions whose pinned fields matched. Null: nothing measured
  yet, when no compaction has been checked.

## What is never recorded

No span holds a word of the person: not the goal, a file name, an argument, a path, a command, an answer, a
reason, or a search query. Spans hold metrics, IDs, digests and sizes. The tests of the program put marks in all of
these and look for them in the stored rows.

## Where a run comes from

`origin_id` is the origin that the run was submitted with, and the CLI submits every run as `user` today. A cron job
marks its child process with `HARNESS_ORIGIN=cron_run`, but the CLI does not read that variable, so a cron run is
recorded as `user`. Whether it should be `cron_run` is a decision of the owner: an origin changes what a run may do.

## How spans are written

The loop does not wait for a span. Spans are sent to the kernel one after another, in order, in the background,
through a queue that holds a fixed number of them. A span that has no room, that the kernel refuses, or that comes
after the end of its run is counted, and the count stands in the last turn as `lost_spans`. When a run ends it waits
for the queue for a short time only, and then it goes on. A run of 200 turns, with a tool call in 199 of them, writes
999 spans: a turn, an attempt, a count and a context span for each of the 200 turns, and a tool call for each of the
199. Any span it does not store is counted in `lost_spans`, so the stored spans plus the lost ones always add up to
what was written. On a busy computer a few of the last writes can miss the wait at the end of the run; they are
counted, not hidden.

A run that a second worker takes over gets its own rows for that worker. The span IDs carry the lease epoch of the
worker, and each row carries it too, so a turn that the second worker begins again is a second row, not a refused
write. A metric counts a turn once. A worker that is killed with SIGKILL loses the spans it had not yet sent: a
killed process cannot count them, so they are not in `lost_spans`. The run record is complete; the trace is not.

## How to read a trace

Ask the kernel for the spans of one run, with its run ID as the trace ID:

    ledger.query_trace { "trace_id": "<run id>" }

It answers with the spans in the order of their start. Each span has its `span_id`, the `parent_span_id` (null for
a turn), its `name`, `start_ns` and `end_ns`, its `status_code` (`OK`, `ERROR` or `UNSET`) and its attributes. To
see the turns of a session, `ledger.list_traces` lists the newest traces first.

## How long it stays

Spans keep their details for 30 days. The retention pass (`ledger.prune_expired`) moves older spans into daily totals
per name and status (`otel_span_days`) and removes their details. The pass runs when the program asks for it; a
span is not removed before then. The count of spans that were not stored is kept with each turn.

## What is not there yet

- Traces are not sent anywhere outside this computer. An export to an OTLP collector is not built, and it is off.
- The waterfall page and the `/metrics` route are built by the local API and the Studio, not here.
- A memory search is not in a span: no memory search runs on the turn of this build.
- A compaction that a person asks for is not in this build.
- A cron run is recorded as `user` (see above).
