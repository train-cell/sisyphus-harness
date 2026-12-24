/**
 * How the tests stood before a conversation went on (plan §7.6). A test that a model has bent in one task may not be the one that "was there"
 * in the next, or one more message would be the way around it. What the person has changed between two tasks is theirs and counts from then on.
 */
import { KernelEvidence } from "@harness/context";
import {
  type Change,
  heldFrom,
  namedIn,
  standOf,
  type TestsBefore,
  testsBefore,
  testsChanged,
} from "@harness/orchestrator";
import type { ContractTypes, KernelClient } from "@harness/protocol";
import type { TaskContract } from "@harness/runtime";
import { UsageError } from "../errors.ts";

/** The state at the beginning of a run. */
export const PHASE = "tests_before";
/** The tests that a look at the end has found changed, each with the digest of what is there now. */
export const LEFT = "tests_left";
const PAGE = 500;

type System = Pick<KernelClient, "call">;
type Checks = Pick<TaskContract, "acceptance_checks">;
type RunEvent = ContractTypes["RunEvent"];
type Stand = Readonly<Record<string, string | null>>;

export const looksAtTests = ({ acceptance_checks }: Checks): boolean =>
  acceptance_checks.some(({ kind }) => kind === "test");

/** How the tests stand now. A project in which nobody could say it later begins no such run. */
export async function lookAtTests(
  root: string,
  base: string | null,
  { acceptance_checks }: Checks,
): Promise<TestsBefore> {
  const measures = acceptance_checks.filter(({ kind }) => kind === "test" || kind === "command");
  try {
    return await testsBefore(
      root,
      base,
      measures.map(({ target }) => target),
    );
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new UsageError(
      `an end condition is measured by the tests, and here nobody can watch over them: ${error.message}`,
    );
  }
}

/** The events of a run from its first one. */
export async function* eventsIn(system: System, run_id: string): AsyncGenerator<RunEvent> {
  for (let after_seq = 0; ; ) {
    const page = await system.call("run.events", { run_id, after_seq, limit: PAGE });
    yield* page.events;
    after_seq = page.last_seq;
    if (page.events.length === 0 || after_seq >= page.head_seq) return;
  }
}

interface EarlierLook {
  readonly before: TestsBefore;
  readonly scope: readonly string[];
  /** What was changed when the run ended, or null when it has worked on after the last look, so nobody knows whose changes there are. */
  readonly left: Stand | null;
}

export interface Held {
  readonly before: TestsBefore;
  /** What counts as changed from the first moment on. */
  readonly bent: readonly Change[];
}

/** The state that the next task of a conversation has to keep. */
export async function heldTests(
  system: System,
  { session_id, except }: { readonly session_id: string; readonly except?: string },
  at: { readonly root: string; readonly base: string | null } & Checks,
): Promise<Held> {
  const { root, base } = at;
  const now = await lookAtTests(root, base, at);
  const earlier = await lastLook(system, session_id, except);
  if (earlier === null) return { before: now, bent: [] };
  const { before: then, left, scope } = earlier;
  const changed = await testsChanged(root, then, namedIn(scope)).catch((error: unknown) => {
    throw new UsageError(
      `nobody can compare the tests with how they were when this conversation began on them: ${String(error)}. Begin a new conversation`,
    );
  });
  const stand = await standOf(
    root,
    changed.map(({ path }) => path),
  );
  const bent = changed.filter(({ path }) => left === null || left[path] === stand[path]);
  if (bent.length === 0) return { before: now, bent };
  const paths = bent.map(({ path }) => path);
  return { before: await heldFrom(root, now, then, paths), bent };
}

/** The last run of the conversation that has watched over tests. A conversation that was forked goes on with the one before it. */
async function lastLook(
  system: System,
  session: string,
  except: string | undefined,
): Promise<EarlierLook | null> {
  for (let session_id: string | null = session; session_id !== null; ) {
    const { runs } = await system.call("run.list", { session_id, limit: PAGE });
    for (const { run_id } of runs) {
      if (run_id === except) continue;
      const { contract } = await system.call("run.get", { run_id });
      const found = looksAtTests(contract) ? await lookOf(system, contract) : null;
      if (found !== null) return found;
    }
    const above: { parent_session_id: string | null } = await system.call("ledger.session_get", {
      session_id,
    });
    session_id = above.parent_session_id;
  }
  return null;
}

async function lookOf(system: System, contract: TaskContract): Promise<EarlierLook | null> {
  const { run_id, project, editable_scope, acceptance_checks } = contract;
  const evidence = new KernelEvidence(system);
  const own = new Set(
    acceptance_checks.filter(({ kind }) => kind === "test").map(({ check_id }) => check_id),
  );
  let before: readonly string[] | null = null;
  let found: readonly string[] | null = null;
  let left: readonly string[] | "nothing" | null = null;
  for await (const { event_type, payload } of eventsIn(system, run_id)) {
    const { phase, message, check_id } = payload as {
      readonly phase?: unknown;
      readonly message?: readonly string[];
      readonly check_id?: string;
    };
    if (phase === PHASE && message !== undefined) before ??= message;
    else if (phase === LEFT && message !== undefined) found = message;
    else if (phase === "check" && check_id !== undefined && own.has(check_id)) {
      left = found ?? "nothing";
      found = null;
    } else if (event_type === "tool_start" || phase === "repair") left = null;
  }
  if (before === null) return null;
  const read = async (handles: readonly string[]) =>
    JSON.parse(await evidence.read(project.project_id, handles));
  return {
    before: (await read(before)) as TestsBefore,
    scope: editable_scope,
    left: left === null || left === "nothing" ? left && {} : ((await read(left)) as Stand),
  };
}
