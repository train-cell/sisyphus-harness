/** `history` and `sessions`: what was done on this computer, and what the harness has changed in itself, the newest first. */
import { BRAND, type MethodResults, type RunSummary } from "@harness/protocol";
import { numberOf, textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { nightLines } from "../daemon/night-lines.ts";
import { readNights } from "../daemon/night-record.ts";
import { daemonWordsOf } from "../daemon/words.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { changesText } from "../history/changes.ts";
import { newest } from "../history/commands.ts";
import { languageOf } from "../history/language.ts";
import { wordsIn } from "../history/words.ts";
import { shortId } from "../runs.ts";
import { type Look, localTime, table } from "../show/look.ts";
import { TRIAL_SURFACE } from "../work/begin.ts";

const USUAL = 20;
const MOST = 500;
/** What is or was in use, or can still come. The rest shows `--changes`. */
const SEEN = new Set([
  "awaiting_approval",
  "approved",
  "shadow",
  "canary",
  "promoted",
  "rolled_back",
]);
const LIST = { limit: { type: "string" }, project: { type: "string" } } as const;

export const history: Command = {
  name: "history",
  places: [],
  options: {
    ...LIST,
    open: { type: "boolean" },
    all: { type: "boolean" },
    changes: { type: "boolean" },
    nights: { type: "boolean" },
  },
  summary: "the runs of this computer and what the harness changed in itself, the newest first",
  help: `  --open          only runs that have not ended
  --all           also jobs and trials of the harness itself
  --project ID    only this project
  --changes       only what the harness has changed in itself, also what did not come into use
  --nights        what the harness has tried for itself at night: each step with its time, its tokens and its end
  --limit N       at most N of each (${USUAL})
Look closer: ${BRAND.command} explain RUN, or ${BRAND.command} evolve show CHANGE. Take a change back: ${BRAND.command} undo CHANGE`,
  async run(invocation) {
    const { given, io, output, kernel, look } = invocation;
    const limit = limitOf(invocation);
    const onlyChanges = given.options.changes === true;
    const project_id = textOf(given, "project");
    if (given.options.nights === true) return tellNights(invocation, limit);
    const isAboutRuns = [project_id, given.options.open, given.options.all].some(Boolean);
    if (onlyChanges && isAboutRuns)
      throw new UsageError("--open, --all and --project are about runs, and --changes shows none");
    if (!kernel.hasHome)
      return empty(invocation, onlyChanges ? { changes: [] } : { runs: [], changes: [] });
    const system = await kernel.system();
    const language = languageOf(io.env);
    const words = wordsIn(language);
    if (onlyChanges) {
      const changes = await newest(system, limit, () => true);
      output.result({ changes }, () =>
        changes.length === 0 ? words.noChanges : changesText(changes, language, look),
      );
      return EXIT.success;
    }
    const asked = {
      ...(project_id === undefined ? {} : { project_id }),
      ...(given.options.open === true ? { open: true } : {}),
      limit: MOST,
    };
    const { runs } = await system.call("run.list", asked);
    const own = given.options.all === true ? runs : runs.filter((run) => run.origin_id === "user");
    const shown = own.slice(0, limit);
    // Whoever asks for some of the runs hears only of them.
    const changes = isAboutRuns ? null : await newest(system, limit, (status) => SEEN.has(status));
    const value = { runs: shown, ...(changes === null ? {} : { changes }) };
    if (shown.length + (changes?.length ?? 0) === 0) return empty(invocation, value);
    output.result(value, () => {
      if (changes === null || changes.length === 0) return runsText(shown, look);
      const own = `${look.strong(words.changes)}\n${changesText(changes, language, look)}`;
      if (shown.length === 0) return own;
      return `${look.strong(words.runs)}\n${runsText(shown, look)}\n\n${own}`;
    });
    return EXIT.success;
  },
};

/** Read from the files that the engine has written, so it asks no kernel. */
function tellNights({ given, io, output, kernel, look }: Invocation, limit: number): ExitCode {
  const { open, all, changes, project } = given.options;
  if ([open, all, changes, project].some((one) => one !== undefined))
    throw new UsageError("--nights is about the harness itself, and the other choices are not");
  const nights = kernel.hasHome ? readNights(kernel.appHome, limit) : [];
  const language = languageOf(io.env);
  output.result({ nights }, () =>
    nights.length === 0
      ? daemonWordsOf(language).noNights
      : nights
          .map((night) => [look.strong(night.night), ...nightLines(night, language)].join("\n  "))
          .join("\n\n"),
  );
  return EXIT.success;
}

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
    const { sessions } = await (await kernel.system()).call("ledger.session_list", {
      ...(project_id === undefined ? {} : { project_id }),
      limit: MOST,
    });
    // The kernel keeps a conversation for each trial too, and nobody has talked in it.
    const talks = sessions.filter(({ surface }) => surface !== TRIAL_SURFACE);
    const found = { sessions: talks.slice(0, limit) };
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
