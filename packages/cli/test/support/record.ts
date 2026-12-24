/** What the real kernel has written down about the runs of a task. A test reads it as `inspect` does, and nothing here stands in for it. */
import { KernelEvidence } from "@harness/context";
import type { ContractTypes, MethodResults } from "@harness/protocol";
import type { Workshop } from "./workshop.ts";

/** All that is needed of a workshop, so that a test can come back with a new connection after its kernel was killed. */
export interface Door {
  readonly at: Pick<Workshop["at"], "system">;
}

type Run = ContractTypes["Run"];
type Payload = Readonly<Record<string, unknown>>;
const PAGE = 200;
/** The kernel takes no line of the record that is longer. */
export const LONGEST_LINE = 64 * 1024;

export async function eventsOf(shop: Door, run_id: string): Promise<readonly Payload[]> {
  const all: Payload[] = [];
  for (let after_seq = 0; ; ) {
    const page = await shop.at.system.call("run.events", { run_id, after_seq, limit: PAGE });
    const last = page.events.at(-1);
    if (last === undefined) return all;
    all.push(...page.events.map(({ payload }) => payload as Payload));
    after_seq = last.run_seq;
  }
}

/** One start of a program of somebody else, from its contract to its end. */
export interface Outside {
  readonly run: Run;
  readonly events: readonly Payload[];
  /** What is written right before the program starts. */
  readonly begins: Payload | undefined;
  readonly evidence: Payload | undefined;
  /** Why it did not start. */
  readonly refused: Payload | undefined;
  readonly effects: MethodResults["run.review"]["effects"];
  readonly answers: MethodResults["run.review"]["approvals"]["answers"];
}

/** All runs since then, the oldest first: the task, and what lies below it. */
export async function runsSince(shop: Door, before: number): Promise<readonly Run[]> {
  const { runs } = await shop.at.system.call("run.list", { limit: 500 });
  const rows = runs.toReversed().slice(before);
  return Promise.all(rows.map(({ run_id }) => shop.at.system.call("run.get", { run_id })));
}

const isOutside = ({ contract }: Run): boolean =>
  contract.privacy.allowed_providers.length > 0 &&
  contract.privacy.allowed_providers.every((name) => name.startsWith("external-"));

export async function outsideSince(shop: Door, before: number): Promise<readonly Outside[]> {
  const runs = (await runsSince(shop, before)).filter(isOutside);
  return Promise.all(
    runs.map(async (run) => {
      const { run_id } = run;
      const events = await eventsOf(shop, run_id);
      const step = (name: string) =>
        events.find((payload) => payload.phase === "external" && payload.step === name);
      const { effects, approvals } = await shop.at.system.call("run.review", { run_id });
      return {
        ...{ run, events, effects, answers: approvals.answers },
        ...{ begins: step("begins"), evidence: step("ended"), refused: step("refused") },
      };
    }),
  );
}

/** The text that an event keeps beside its line, for example a diff. */
export async function textOf(shop: Door, run: Run, event: Payload | undefined) {
  const handles = (event?.message ?? []) as readonly string[];
  const { project_id } = run.contract.project;
  return new KernelEvidence(shop.at.system).read(project_id, handles);
}

/** The last line of the board with this change of a part. */
export async function boardLine(
  shop: Door,
  before: number,
  change: string,
  card: string,
): Promise<Payload | undefined> {
  const [task] = await runsSince(shop, before);
  const events = await eventsOf(shop, task?.run_id ?? "");
  return events.findLast((one) => one.change === change && one.card === card);
}

export const longest = (events: readonly Payload[]): number =>
  Math.max(...events.map((payload) => Buffer.byteLength(JSON.stringify(payload))));
