/**
 * The hooks as the `hooks` command lists them, for the page's `site` port (plan §12): the hooks of the product, of the person and of
 * the store, each with its state and what it said lately, and whether hooks are switched on. Reading only: approving or withdrawing a hook
 * stays with the command line.
 */

import type { SiteHookRun, SiteHooks } from "@harness/bff";
import { listHooks } from "@harness/hooks";
import { contractSchemas, KernelClient, type MethodResults } from "@harness/protocol";
import { codeOf } from "../cause.ts";
import { EVERY_MODEL, HOOKS, storedFlags } from "../work/flags.ts";
import { hookFoldersLive } from "../work/hook-places.ts";
import { spansOf } from "../work/spans.ts";

/** Tasks of the person and their jobs. The harness tries things for itself too, and one night of that would leave none of theirs in the list. */
const THEIRS = ["user", "cron_run"] as const;
/** So many of the newest runs are looked through, and so many of what is found are shown for each hook. */
const MOST_RUNS = 30;
const MOST_SAID = 5;
/** The first lines of the words of a hook. All of them are at most 512 letters. */
const MOST_LINES = 3;
const MOST_LETTERS = 300;
const DIGEST = /^[0-9a-f]{64}$/;

/** The hooks of this app home and the switch, read from the kernel. The connection to the kernel is closed when the answer is known. */
export async function hooksOf(appHome: string): Promise<SiteHooks> {
  const system = await KernelClient.connect({ appHome, as: "system" });
  try {
    const kernel = { hasHome: true, system: async () => system };
    const folders = [...(await hookFoldersLive(kernel, appHome))];
    const listed = await listHooks({ appHome, folders });
    const lately = await latelyOf(system);
    const row = (await storedFlags(system)).find(
      (found) => found.flag_id === HOOKS.flag_id && found.model_id === EVERY_MODEL,
    );
    return {
      is_on: row?.value.value === true,
      hooks: listed.map(({ hook_id, state, source, problem }) => ({
        hook_id,
        state,
        event: source?.manifest.event ?? null,
        security: source?.manifest.security ?? false,
        sha256: source?.sha256 ?? null,
        problem,
        lately: lately.get(hook_id) ?? [],
      })),
    };
  } finally {
    await system.close();
  }
}

type System = Pick<KernelClient, "call">;
type Run = Pick<MethodResults["run.list"]["runs"][number], "run_id" | "project_id" | "created_at">;
/** A run of a hook as its span has it: the words are named by their digest, and lie in the project of the run. */
interface Found {
  readonly hook_id: string;
  readonly ended_ms: number;
  readonly run: Run;
  readonly status: SiteHookRun["status"];
  readonly decision: SiteHookRun["decision"];
  readonly verdict: SiteHookRun["verdict"];
  readonly said_sha256: unknown;
}

/** What each hook did lately, by its ID. Runs work beside each other, so all that is found is put in order before the newest are taken. */
async function latelyOf(system: System): Promise<ReadonlyMap<string, readonly SiteHookRun[]>> {
  const listed = await Promise.all(
    THEIRS.map((origin_id) => system.call("run.list", { origin_id, limit: MOST_RUNS })),
  );
  const runs = listed
    .flatMap((page) => page.runs)
    .sort((one, other) => Date.parse(other.created_at) - Date.parse(one.created_at))
    .slice(0, MOST_RUNS);
  const found = (await Promise.all(runs.map((run) => hooksIn(system, run)))).flat();
  found.sort((one, other) => other.ended_ms - one.ended_ms);
  const lately = new Map<string, readonly SiteHookRun[]>();
  for (const [hook_id, all] of Map.groupBy(found, (one) => one.hook_id))
    lately.set(
      hook_id,
      await Promise.all(all.slice(0, MOST_SAID).map((one) => shown(system, one))),
    );
  return lately;
}

async function hooksIn(system: System, run: Run): Promise<Found[]> {
  const began = Date.parse(run.created_at);
  return (await spansOf(system, run.run_id)).flatMap(({ name, end_ns, attributes }) => {
    if (name !== "harness.hook.exec") return [];
    // The program of the run writes them, so nothing is believed about their form.
    const { hook_id, hook_status, decision, verdict, said_sha256 } = attributes as Readonly<
      Record<string, unknown>
    >;
    const status = contractSchemas.HookStatus.safeParse(hook_status);
    if (typeof hook_id !== "string" || !status.success) return [];
    return {
      ...{ hook_id, run, said_sha256, status: status.data },
      // The spans count from the start of the run.
      ended_ms: began + end_ns / 1_000_000,
      decision: contractSchemas.HookAction.safeParse(decision).data ?? null,
      verdict: verdict === "deny" || verdict === "ask" ? verdict : "allow",
    };
  });
}

async function shown(system: System, one: Found): Promise<SiteHookRun> {
  const { ended_ms, run, status, decision, verdict, said_sha256 } = one;
  const words = await wordsOf(system, run.project_id, said_sha256);
  const first = words?.split("\n").slice(0, MOST_LINES).join("\n") ?? null;
  const said = first === null ? null : [...first].slice(0, MOST_LETTERS).join("");
  return {
    ...{ at: new Date(ended_ms).toISOString(), run_id: run.run_id, status, decision, verdict },
    ...{ said, is_cut: said !== words },
  };
}

/** The kernel hides its secrets in them here, before anything is cut: of half a secret nobody could say later that it is one. */
async function wordsOf(
  system: System,
  project_id: string,
  sha256: unknown,
): Promise<string | null> {
  if (typeof sha256 !== "string" || !DIGEST.test(sha256)) return null;
  try {
    const { data_hex } = await system.call("store.get_blob", {
      sha256,
      project_id,
      redacted: true,
    });
    // A program often ends its words with a line break, and that is no line of them.
    return Buffer.from(data_hex, "hex").toString("utf8").trim();
  } catch (error) {
    // They are kept for 14 days, and the span for 30.
    if (codeOf(error) === "ERR_NOT_FOUND") return null;
    throw error;
  }
}
