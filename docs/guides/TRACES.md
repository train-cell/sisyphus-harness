# Traces of a turn

A trace shows what one run did, turn by turn: how long each model request took, which tools ran, what the hooks
decided, and what the context held. It is written by the program into the local ledger, and it stays on this computer.

## What is recorded

One run is one trace. Its ID is the run ID. Times are nanoseconds from the start of the run in the record, so a
worker that takes the run over goes on in the same trace. Each span also says `turn_index`, the number of its turn, and
`lease_epoch`, the number of the worker that wrote it.

- `harness.turn`: one model request of the run and the work that follows it. It has no parent. It begins before the
  context of the request is assembled, so the spans of the context lie inside it. It has `session_id`, the origin of
  the run (`origin_id`), the `surface`, `project_id`, and `language_mix`: the shares of Greek and Latin letters in the
  goal (no words). It also says `lost_spans`: how many spans of this run were not stored. The last turn of a run
  carries the final count. A run can end after the context of a turn and before its request, for example because a
  hook refused the task. That turn is written too, with `asked_model: false` and the status `UNSET`, so nothing in the
  trace hangs below a span that is not there. It does not count as a turn in `/metrics`.
- `harness.memory.retrieve`: one search in the notes of the project (the tool `recall`), also when a script made it.
  It has `mode` (`keyword`, `hybrid` or `deep`: the step that the search ended with), `hits`, `top_score` (null when
  nothing was found) and `latency_ms`, the time inside the memory program. The span itself also holds the wait for the
  program. The words that were looked for are not in it. A search in past conversations (the tool `past`) is a tool
  call and has no span of its own beside that.
- `harness.tokenizer.count`: one per request. It has `model_id`, `profile_id` (the tokenizer), `predicted_tokens` (the
  system prompt and the history, as counted) and `method`, the worst way that was used for a part of the request:
  `hf_json` (the tokenizer file of the model), `calibrated` (from the letters, with the margin that was measured for
  them; with the profile `estimate-calibrated` also corrected by what the provider has counted before) or `bytes` (one for each byte, when the kernel could not count: a bound). None of them is exact: the count is
  of the text of the messages with an allowance around each one, and not of the bytes that go to the provider.
- `harness.context.append`: one per request, with the tokens of its slots: `system_tokens`, `history_tokens` and
  `total_tokens`. `appended_tokens` is what is new since the request before in this run, and all of the history in the
  first one. `skill_catalog_tokens` is what the list of the skills takes inside the prompt. `prefix_sha256` is the
  digest of the tools and the prompt, and `prefix_changed` says whether the conversation began in another way in the
  request before, so that a provider has to read all of it again. It is null when there was none before.
- `harness.compaction`: one per compaction, from its one result. It has the outcome, the code of a refusal, the
  `trigger` (`window`, `background`, or `asked` when the person wanted it), `trigger_ratio`, `before_tokens`,
  `after_tokens`, `handoff_id`, `recall_verified` (the pinned fields matched after it) and `summary_model_asked`.
- `harness.llm.call`: one attempt of a model request. It names its turn as parent. It has `provider_id` and
  `model_id`, `ttft_ms` (from the start of the attempt to its first piece), `decode_tps` (from the first piece to the
  last one), `prompt_tokens`, `cached_tokens` and `completion_tokens` as the provider reported them, `finish_reason`
  (a word that the protocol of the provider does not have is `other`), and `drift_pct` (how far the predicted input
  tokens were from the reported ones).
- `harness.tool.exec`: one tool call. It names its turn as parent. It has `tool_name`, `scope` (the class of the tool,
  such as `read` or `shell`), `sandboxed` and `exit_code`, `output_bytes` (the whole output) and `compressed_bytes`
  (the part that the model got), `evidence_handle` when the model did not get all of it, and `failure_code`.
  `sandboxed` is true for a command and for a script. `exit_code` is there when a command ended by itself. Both are
  null for every other tool.
- `harness.hook.exec`: one run of a hook. A hook around a tool call names the span of that call as its parent. A hook
  of a turn names the turn. The hooks before the first request name the turn that comes, which begins with them. It
  has `hook_id`, the `event`, `security` (true for a hook whose failure stops the call), `hook_status` (how the
  program of the hook ended), its `decision` (null when it gave none), `verdict` (what counted in the end: `allow`,
  `ask` or `deny`), `duration_ms`, `output_bytes`, `tool_name`, and `arguments_before_sha256` and
  `arguments_after_sha256`: two different digests mean that the hook changed the call.

A number that nobody measured is `null`, never `0`. For example, a provider that reports no cached tokens gives
`cached_tokens: null`, and a turn with one piece of text has `decode_tps: null`.

## The numbers of `/metrics`

`web` answers `GET /metrics` in the text form of Prometheus, on this computer only and without a sign-in. The lines that
begin with `harness_web_` are counts of the server itself. The others are read from the record of the kernel:

| Name | Type | What it is |
|---|---|---|
| `harness_turns_total` | counter | Turns. Each turn number of a run counts once, also when a second worker begins it again |
| `harness_llm_ttft_seconds` | summary | `_sum` and `_count` of the time to the first piece, of the model calls that measured it |
| `harness_llm_decode_tps` | summary | `_sum` and `_count` of the tokens per second, of the model calls that measured them |
| `harness_tokenizer_mape_ratio` | gauge | Mean error of the counted prompt against the count of the provider for the same turn |
| `harness_compaction_recall_ratio` | gauge | Share of the compactions after which the pinned fields were still there |
| `harness_evolution_candidates_total` | gauge | Changes of the harness by `ring` and `verdict`, where they stand now. A change that moves on leaves its old place |
| `harness_host_ram_pressure_ratio` | gauge | Part of the memory of this computer that is in use |
| `harness_web_record_runs_total` | counter | Runs that these numbers were read from |
| `harness_web_record_read_timestamp_seconds` | gauge | When they were read |

- What only grows is counted from one week before the first question to this `web`, and the `HELP` line says that time. A
  run stays in it when it gets older, so the number does not fall. It begins again when `web` starts again.
- The two means are over the runs of the last 7 days that measured them.
- Of the week before the first question only the newest 200 runs are read. When there were more, the `HELP` line says so.
- One reading serves everybody for 30 seconds. A question never starts a kernel: while none works, the last reading
  stands, and `harness_web_record_read_timestamp_seconds` says how old it is.
- A program writes the last turn of its run when the run has ended already. So a run is read again until a minute after its
  end, and only then its numbers stand.
- What nobody measured has no line. It is never written as `0`.
- No label holds an ID, a name, a path or a word.

The queue depth of the plan has no line: no part of the program keeps such a number.

## What the requests of a run were for

`costs --run RUN` and the page of a run in the History say what the requests of one task were for: of the run itself and of
every run that worked for it. Each request counts in one row, so the rows and the repeated context together are the tokens
of the receipt.

- Useful work: every request that is in no other row.
- Planning: the requests of a run in `plan` mode, and of an agent that plans or splits the task.
- Retries: a request that failed, one whose answer was refused, and what comes after a failed check.
- Checks: the requests of an agent that reviews. The commands that check a task run without a model. They are counted
  beside the rows, with their time.
- Learning: a run that the harness makes for its own learning.
- Repeated context: the input tokens that the server of the model says it read again from its cache. A server that does not
  say it leaves this "not measured", and those tokens are in the other rows.

## What is never recorded

No span holds a word of the person: not the goal, a file name, an argument, a path, a command, an answer, a
reason, or a search query. Spans hold metrics, IDs, digests and sizes. The tests of the program put marks in all of
these and look for them in the stored rows. A tool that the harness has grown gives the code of its refusal itself: it is
kept only when it has the form of a code (`ERR_` and capital letters), and it is `ERR_TOOL_FAILED` otherwise.

## Where a run comes from

`origin_id` is the origin that the run was submitted with, as the record of the kernel has it, and `surface` is that of
its conversation. A run of the person is `user`. A job of the clock is `cron_run`: the worker that starts it says so in
`HARNESS_ORIGIN`, and the program takes only the words `cron_run`, `evolve_trial` and `growth_trial` from there. With
any other word it starts nothing. A trial of a lesson is `replay` on the surface `eval`, and the trials of the engine
are `evolve_trial` and `growth_trial`. An origin other than `user` takes rights away and never gives one.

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
a turn), its `name`, `start_ns` and `end_ns`, its `status` (`OK`, `ERROR` or `UNSET`) and its attributes. To
see the turns of a session, `ledger.list_traces` lists the newest traces first.

## How long it stays

Spans keep their details for 30 days. The retention pass (`ledger.prune_expired`) moves older spans into daily totals
per name and status (`otel_span_days`) and removes their details. The pass runs when the program asks for it; a
span is not removed before then. The count of spans that were not stored is kept with each turn.

## What is not there yet

- Traces are not sent anywhere outside this computer. An export to an OTLP collector is not built.
