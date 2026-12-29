# @harness/runtime

Runs one task from its contract to its receipt: `runTask(contract, deps)` (plan §7.1 and H4).

It decides nothing about permissions, tools or checks. Those come in as `deps`:

| Dependency | What it does | Who builds it |
|---|---|---|
| `provider` | Talks to one endpoint (`openAiCompatible`, `anthropicCompatible`) | here |
| `store` | Keeps every event before anybody sees it (`KernelRunStore`; `MemoryRunStore` for tests) | here |
| `gate` | Allows or refuses each call | the permission engine |
| `host` | Plans a call, runs it, and looks what became of a change | the tools |
| `checks` | Decides the acceptance checks | the verifiers |

What it holds to:

- Messages that were sent never change. The next request has them letter by letter, so the provider's cache can work.
- One bad call refuses the whole answer, and nothing of it runs. The model gets a short correction.
- Reads run side by side, changes in the order of the answer.
- A change is recorded before it begins. If nobody knows what became of it, the runtime looks. It never does it again to find out.
  A call that its tool certainly did not begin is closed without a look, and the run goes on.
- After a cancel no change begins. A change whose tool did not stop in time stays unknown, because it may still happen.
- A message, its session entry and its event are one write of the kernel: all of it is there, or nothing.
- The same failure three times ends the run. After the second time the model is told to do something else.
- `succeeded` needs every required check to have passed. No word of the model replaces a check.
- A worker that cannot reach the kernel stops after 3 seconds and writes nothing more. The next worker goes on from the record.
- Limits count an unknown use with a high estimate. The receipt says that it is unknown.
- A run stops 12 seconds before its deadline, so that a slow tool, the look at its change and the receipt still fit.
- No key is read from the environment. A key comes from the `CredentialBroker` only, and only for its own endpoint.
- Optional behavior has a flag in `src/flags/registry.ts`, and every flag is off until a benefit is proven.

To see a run over the replay server and a real kernel (first `cargo build -p harness-kernel`):

<!-- check: run at=checkout timeout=300 -->
```bash
node packages/runtime/test/show-run.ts
```

The loop itself is `vendor/pi-agent`. Our changes to it are listed in `vendor/pi-agent/CHANGES.md`.

## The trace of a turn (plan §15)

`RunDeps.trace` is an optional `RunTrace`. Without it a run writes no spans. `KernelTrace` (`src/trace/kernel.ts`) is the
one that writes: it sends each span through `ledger.write_span` in the background, in order, from a queue with a fixed
room. A span that has no room, that the kernel refuses, or that comes after the end of its run is counted, and the last
`harness.turn` says how many (`lost_spans`). A run waits for the queue only for a short time at its end.

- The span IDs (`src/trace/ids.ts`) are digests of the run, the lease epoch of the worker, the turn and the call. A
  child can name its parent before the parent is written, and a worker that takes a run over never repeats an ID.
- `attributes.ts` makes the attributes of an attempt (`ttft_ms`, `decode_tps`, tokens, `drift_pct`) and the share of
  Greek and Latin letters of the goal (`language_mix`). A number that nobody measured is `null`.
- `metrics.ts` (`metricsOf`) makes the numbers of §15 from the stored spans. It reads and does not write.
- No span holds a word of the person: marks in the goal and the files are looked for in the raw rows by the tests.

The loop writes the turn, the attempts and the tool calls. `packages/context` and `packages/cli/src/work/context.ts`
write the count, the context and a compaction. The hooks write their own spans, below the call they belong to.

