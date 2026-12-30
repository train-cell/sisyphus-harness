# Traces of a turn

A trace shows what one run did, turn by turn: how long each model request took, which tools ran, what the hooks
decided, and what the context held. It is written by the program into the local ledger, and it stays on this computer
unless you send the steps of a run to [your own collector](#to-your-own-collector).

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
  `after_tokens`, `handoff_id`, `recall_verified` (the pinned fields matched after it) and `summary_model_asked` (whether
  a model was asked for the summary, also when the rules had to write it then).
- `harness.llm.call`: one attempt of a model request, also of the one for a summary. It names its turn as parent. It has `provider_id` and
  `model_id`, `ttft_ms` (from the start of the attempt to its first piece), `decode_tps` (from the first piece to the
  last one), `prompt_tokens`, `cached_tokens` and `completion_tokens` as the provider reported them, `finish_reason`
  (a word that the protocol of the provider does not have is `other`), and `drift_pct` (how far the predicted input
  tokens were from the reported ones).
- `harness.tool.exec`: one tool call. It names its turn as parent. It has `tool_name`, `scope` (the class of the tool,
  such as `read` or `shell`), `sandboxed` and `exit_code`, `output_bytes` (the whole output) and `compressed_bytes`
  (the part that the model got), `evidence_handle` when the model did not get all of it, and `failure_code`.
  `sandboxed` is true for a command and for a script. `exit_code` is there when a command ended by itself. Both are
  null for every other tool.
  When one call of an answer is wrong, none of them runs and none has a span. In the record the wrong one has its code, and the others have
  `ERR_ANSWER_REFUSED`.
- `harness.hook.exec`: one run of a hook. A hook around a tool call names the span of that call as its parent. A hook
  of a turn names the turn. The hooks before the first request name the turn that comes, which begins with them. It
  has `hook_id`, the `event`, `security` (true for a hook whose failure stops the call), `hook_status` (how the
  program of the hook ended), its `decision` (null when it gave none), `verdict` (what counted in the end: `allow`,
  `ask` or `deny`), `duration_ms`, `output_bytes`, `tool_name`, and `arguments_before_sha256` and
  `arguments_after_sha256`: two different digests mean that the hook changed the call. `said_sha256` is the digest of its
  reason, which lies in the store of the project for 14 days ([source](../../crates/harness-ledger/src/blobs.rs)). It is
  null when the hook gave none.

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
| `harness_inference_queue_depth` | gauge | Requests to models that wait for the first piece of their answer, over all providers |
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

How many model requests wait for their turn has no line: no part of the program keeps such a number.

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

Spans keep their details for 30 days ([source](../../crates/harness-ledger/src/retention.rs)). The retention pass (`ledger.prune_expired`) moves older spans into daily totals
per name and status (`otel_span_days`) and removes their details. The pass runs when the program asks for it; a
span is not removed before then. The count of spans that were not stored is kept with each turn.

## To your own collector

You can send the steps of one run to a program that shows traces, over OTLP/HTTP with JSON. It is off in a new home, and
nothing ever sends by itself: each time you ask for one run, look at what would go, and say yes.

**Set the address.** Write it into `config/telemetry.json` in the folder of the app. Nobody else may be able to change
the file (`chmod 600`):

<!-- check: parse -->
```json
{"otlp": {"url": "http://127.0.0.1:4318/v1/traces"}}
```

- The address is the whole one, with its path. `https` goes to any host. `http` goes only to this computer, as
  `127.0.0.1` or `[::1]`: a name such as `localhost` could lead somewhere else.
- An address in numbers is written as four numbers, such as `10.0.0.5`. Other spellings, such as `2130706433` or `127.1`,
  are refused, because nobody can read where they lead. Only `127.0.0.1` and `[::1]` count as this computer. Every name and
  every other number counts as another one, also when it leads back here.
- A private address, for example a computer in your own network, needs `https` too, and a certificate that this computer
  trusts. That is the same rule as for the servers of models.
- An address with a user name, a key or a question mark is refused, and so is any other name in the file. What stands in a
  refused file is never repeated in an answer or a log.
- Take the file away, and it is off again. The page of the privacy settings says whether an address is set, and which host.

**A collector that wants a key.** Store the key first, and write only its name beside the address:

<!-- check: parse -->
```json
{"otlp": {"url": "https://otel.example/v1/traces", "key": "my-collector", "header": "x-api-key"}}
```

- `key` is the name that you gave to `key set`, and never the key itself. A key that is not stored stops the export before the
  question. So does one that a program prints for you: such a program can wait for you, and an export has little time.
- `header` is the header in which the key goes, in small letters. Without it the key goes as `authorization: Bearer KEY`, which most
  collectors want. A header that says where a message goes or where it ends is refused, for example `host`.
- The look says the name of the key and of the header, never the key. A yes counts for both: with another key or header in the
  file nothing goes, and you look again.
- The key goes only to this address, and never after a redirect. The other end can have it although no step was taken: it
  comes before the steps.

**Look, then send.**

<!-- check: help there is no run and no collector in a new home -->
```bash
sisyphus trace export last --dry-run
sisyphus trace export last
```

`--dry-run` sends nothing. It writes to standard output the very bytes that would go, and beside them, on the other
output, what the second command shows before its question: the run and when it began, the address and whether it is this
computer, the number of steps, the names of the attributes that go, and how many steps, attributes and events stay here.
Only a yes at a terminal sends, so there is no `--yes`. A yes counts for what you have seen: when the run has got more
steps meanwhile, or the file has another address or key, nothing goes and you look again. Read the path of the address too: on
a host that serves many people it says who gets the steps. Some collectors have a key in it, so of a part with 20 signs
or more only the first six are shown ([source](../../crates/harness-kernel/src/methods/trace.rs)). When the rest matters, look into the file yourself.

**What goes.** The kind of each step, its times, whether it went well, and these attributes:

- numbers: `after_tokens`, `appended_tokens`, `before_tokens`, `cached_tokens`, `completion_tokens`, `compressed_bytes`,
  `decode_tps`, `drift_pct`, `duration_ms`, `exit_code`, `history_tokens`, `hits`, `latency_ms`, `lease_epoch`,
  `lost_spans`, `output_bytes`, `predicted_tokens`, `prompt_tokens`, `skill_catalog_tokens`, `system_tokens`,
  `top_score`, `total_tokens`, `trigger_ratio`, `ttft_ms`, `turn_index`
- yes or no: `asked_model`, `prefix_changed`, `recall_verified`, `sandboxed`, `security`, `summary_model_asked`
- one word of a fixed list each: `decision`, `finish_reason`, `hook_status`, `method`, `mode`, `origin_id`, `outcome`,
  `scope`, `surface`, `trigger`, `verdict`

The IDs of the run and of its steps go as the beginning of their SHA-256, because OTLP wants IDs of a fixed length. The
hash of the same run is always the same, so whoever has an ID of yours can find it there. Each request also has the name of
this program and its version, and the collector sees the address of your network, as every server does.

**What it tells.** Numbers say something too. Whoever reads them learns when you worked and for how long, how much each
model request read and wrote, how many tools and commands ran, how each command ended, and how long its output was. So the
size of a file that a command printed is there, and what stood in it is not. A command chooses its own exit code and the
length of its output, so a run that somebody has led astray could spell something with them: `--dry-run` shows every
number. Send only to a collector whose readers may know that.

**What stays.** Everything else, also what a later version adds: the names of projects, conversations, models, providers,
tools and hooks, every digest, every event, a word that is not on its list, and a number that is a stored key. It is left
out and counted, and the count goes with each step (`droppedAttributesCount`, `droppedEventsCount`).

A run that was held to this computer goes only to a collector on this computer.

**What can happen.** Up to 500 steps are in one request, and each request is tried once. A request has
20 seconds, and all of them together two minutes
([source](../../crates/harness-kernel/src/methods/trace.rs)). Nothing is sent again by itself.

"Nothing was sent" means that no part of a step has left. The other end can know all the same that somebody called: it sees
the address of your network, and when the connection breaks at its beginning also the path, the name of this program and the
length of what would have come.

| What you read | Exit | What it means |
|---|---|---|
| it took N steps | 0 | the collector said yes to all of them |
| it did not take some | 1 | it took a part, and says how many it did not take |
| it did not take it, another address, no connection, no certificate | 6 | that request was not taken. What had been taken before is said |
| nobody can say whether it was taken | 7 | no whole answer came, or something between you and the collector gave up. Look into the collector before you send again: it could have it twice |
| no address, or one that does not count | 2 | nothing was sent |
| the run is held to this computer | 4 | nothing was sent |
| no yes, or no person at a terminal | 3 | nothing was sent |

The words of the collector are not shown, because they are the text of somebody else. A redirect is not followed. Proxy
settings of the computer do not count. The record keeps for 30 days ([source](../../crates/harness-ledger/src/retention.rs)) that you sent it: the run, the host, the number of steps
and how it ended, and never the path of the address. The log of the kernel has one line with the same.

Collectors that speak only gRPC are not served.
