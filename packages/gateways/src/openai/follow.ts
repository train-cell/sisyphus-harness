/** What a run says, from its first event to its end, as a caller of the API can hear it. */
import { type ContractTypes, type KernelClient, KernelError } from "@harness/protocol";

export type Run = ContractTypes["Run"];
type RunEvent = ContractTypes["RunEvent"];

export type Told =
  /** `isNew`: the model has done something in between, so a new piece of text begins. */
  | { readonly kind: "text"; readonly text: string; readonly isNew: boolean }
  /** The piece that was being written does not count: the model begins it again. */
  | { readonly kind: "dropped" }
  /** The run waits for a yes of the person. */
  | { readonly kind: "question"; readonly code: string; readonly summary: string }
  /** Nobody could be asked, so the answer was no, and the run goes on without it. */
  | { readonly kind: "not_allowed"; readonly summary: string }
  | { readonly kind: "end"; readonly run: Run };

const PAGE = 500;

export async function* tell(
  kernel: KernelClient,
  run_id: string,
  signal: AbortSignal,
): AsyncGenerator<Told, void, undefined> {
  let isNew = true;
  for await (const { event_type, payload } of eventsOf(kernel, run_id, signal)) {
    const given = payload as { readonly [name: string]: unknown };
    const words = (name: string): string => {
      const value = given[name];
      return typeof value === "string" ? value : "";
    };
    if (event_type === "token_delta") {
      const text = words("text");
      if (text === "") continue;
      yield { kind: "text", text, isNew };
      isNew = false;
    } else if (event_type === "approval_needed") {
      const [code, summary] = [words("short_code"), words("summary")];
      yield code === "" ? { kind: "not_allowed", summary } : { kind: "question", code, summary };
    } else if (event_type === "status" && given.drop_text === true) {
      yield { kind: "dropped" };
      isNew = true;
    } else isNew = true;
  }
  if (!signal.aborted) yield { kind: "end", run: await kernel.call("run.get", { run_id }) };
}

/** Every event once and in order. When the kernel leaves some out because we were slow, they are read from its record. */
async function* eventsOf(
  kernel: KernelClient,
  run_id: string,
  signal: AbortSignal,
): AsyncGenerator<RunEvent, void, undefined> {
  let last = 0;
  for (;;) {
    const jump = new AbortController();
    const until = AbortSignal.any([signal, jump.signal]);
    const live = kernel.follow(run_id, last, { signal: until, onReset: () => jump.abort() });
    for await (const event of live) {
      last = event.run_seq;
      yield event;
    }
    if (signal.aborted || !jump.signal.aborted) return;
    for (;;) {
      const page = await kernel.call("run.events", { run_id, after_seq: last, limit: PAGE });
      if (page.reset !== undefined)
        throw new KernelError({
          code: "ERR_TEXT_GONE",
          message: `a part of the answer of ${run_id} is not in the record any more`,
          outcome: "answered",
        });
      if (page.events.length === 0) break;
      for (const event of page.events) {
        last = event.run_seq;
        yield event;
      }
    }
  }
}
