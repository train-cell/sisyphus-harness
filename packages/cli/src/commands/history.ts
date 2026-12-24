/** `history` and `sessions`: what was done on this computer, the newest first. */
import { BRAND, type MethodResults, type RunSummary } from "@harness/protocol";
import { numberOf, textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { shortId } from "../runs.ts";
import { type Look, localTime, table } from "../show/look.ts";

const USUAL = 20;
const MOST = 500;
const LIST = { limit: { type: "string" }, project: { type: "string" } } as const;

export const history: Command = {
  name: "history",
  places: [],
  options: { ...LIST, open: { type: "boolean" }, all: { type: "boolean" } },
  summary: "the runs of this computer, the newest first",
  help: `  --open          only runs that have not ended
  --all           also jobs and trials of the harness itself
  --project ID    only this project
  --limit N       at most N runs (${USUAL})`,
  async run(invocation) {
    const { given, output, kernel, look } = invocation;
    const limit = limitOf(invocation);
    if (!kernel.hasHome) return empty(invocation, { runs: [] });
    const project_id = textOf(given, "project");
    const asked = {
      ...(project_id === undefined ? {} : { project_id }),
      ...(given.options.open === true ? { open: true } : {}),
      limit: MOST,
    };
    const { runs } = await (await kernel.system()).call("run.list", asked);
    const own = given.options.all === true ? runs : runs.filter((run) => run.origin_id === "user");
    const shown = own.slice(0, limit);
    if (shown.length === 0) return empty(invocation, { runs: [] });
    output.result({ runs: shown }, () => runsText(shown, look));
    return EXIT.success;
  },
};

export const sessions: Command = {
  name: "sessions",
  places: [],
  options: LIST,
  summary: "the conversations of this computer, the last used first",
  help: `  --project ID    only this project
  --limit N       at most N sessions (${USUAL})`,
  async run(invocation) {
    const { given, output, kernel, look } = invocation;
    const limit = limitOf(invocation);
    if (!kernel.hasHome) return empty(invocation, { sessions: [] });
    const project_id = textOf(given, "project");
    const found = await (await kernel.system()).call("ledger.session_list", {
      ...(project_id === undefined ? {} : { project_id }),
      limit,
    });
    if (found.sessions.length === 0) return empty(invocation, { sessions: [] });
    output.result(found, () => sessionsText(found, look));
    return EXIT.success;
  },
};

function limitOf({ given }: Invocation): number {
  const limit = numberOf(given, "limit") ?? USUAL;
  if (limit < 1 || limit > MOST) throw new UsageError(`--limit takes 1 to ${MOST}`);
  return limit;
}

function empty({ output }: Invocation, value: unknown): ExitCode {
  output.result(value, () => `Nothing here yet. Begin with: ${BRAND.command} run "…"`);
  return EXIT.success;
}

export function runsText(runs: readonly RunSummary[], look: Look): string {
  const rows = runs.map((run) => [
    shortId(run),
    localTime(run.created_at),
    signOf(run.state) + run.state.replaceAll("_", " "),
    run.goal,
  ]);
  return table(rows, look.width);
}

function signOf(state: RunSummary["state"]): string {
  if (state === "succeeded") return "✓ ";
  if (state === "failed" || state === "budget_exhausted") return "✗ ";
  if (state === "cancelled") return "- ";
  return state.startsWith("waiting") || state === "reconciling" ? "? " : "· ";
}

function sessionsText({ sessions }: MethodResults["ledger.session_list"], look: Look): string {
  const rows = sessions.map((one) => [
    one.session_id.slice(0, 20),
    localTime(one.updated_at),
    one.status,
    one.mode.replaceAll("_", " "),
    one.repo_root ?? one.project_id ?? "no project",
  ]);
  return table(rows, look.width);
}
