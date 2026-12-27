/**
 * The numbers of the trials of one change, from the runs that the kernel has written down before they began (plan §11.3). Nothing is
 * estimated here but the range of a share, and what no run has measured is null.
 */
import type { MethodResults } from "@harness/protocol";
import { useQueries } from "@tanstack/react-query";
import { useEffect } from "react";
import { get } from "../../api/client.ts";
import { useList } from "../../api/read.ts";

export type ArenaRow = MethodResults["arena.list_runs"]["items"][number];

export interface Tries {
  readonly solved: number;
  readonly of: number;
}

export interface Comparison {
  readonly name: string;
  /** The answers of the model were a recording, so the numbers prove the test and not the model. */
  readonly isRecording: boolean;
  readonly before: Tries;
  readonly after: Tries;
}

/** The names of the two versions in a trial (`python/harness_eval/gate/trial.py`). The second run of the old one only shows the noise. */
const [BEFORE, AFTER] = ["baseline", "candidate"] as const;
const armOf = ({ arm }: ArenaRow): string => arm.split(" ")[0] ?? "";

/** The kernel has no field for it: the arm, the model or the suite of such a run says it by its name. */
export const isRecorded = ({ arm, model_id, suite_id }: ArenaRow): boolean =>
  /(?:^|[^a-z])(?:replay|recorded|recording)(?:$|[^a-z])/i.test(`${arm} ${model_id} ${suite_id}`);

const sum = (rows: readonly ArenaRow[], arm: string): Tries =>
  rows
    .filter((row) => armOf(row) === arm)
    .reduce((all, row) => ({ solved: all.solved + row.solved, of: all.of + row.attempts }), {
      solved: 0,
      of: 0,
    });

/** One comparison for each group of tasks, in the order in which the runs have begun. */
export function comparisonsOf(runs: readonly ArenaRow[]): Comparison[] {
  const suites = new Map<string, ArenaRow[]>();
  for (const run of [...runs].reverse())
    suites.set(run.suite_id, [...(suites.get(run.suite_id) ?? []), run]);
  return [...suites].map(([name, rows]) => ({
    name,
    isRecording: rows.some(isRecorded),
    before: sum(rows, BEFORE),
    after: sum(rows, AFTER),
  }));
}

/** 95 of 100 such ranges have the true share in them (Wilson). With few tries it is wide, and that is what a person has to see. */
const Z = 1.959964;
export function likely({ solved, of }: Tries): readonly [low: number, high: number] | null {
  if (of === 0) return null;
  const share = solved / of;
  const z2 = (Z * Z) / of;
  const middle = share + z2 / 2;
  const width = Z * Math.sqrt((share * (1 - share)) / of + z2 / (4 * of));
  const inside = (value: number) => Math.min(1, Math.max(0, value / (1 + z2)));
  return [solved === 0 ? 0 : inside(middle - width), solved === of ? 1 : inside(middle + width)];
}

const ROWS = 200;

/** The runs of one change. The kernel lists all runs, the newest first, so it is asked until they are older than the change. */
export function useRunsOf(candidate_id: string, created_at: string | undefined) {
  const found = useList<ArenaRow>(`/arena/runs?limit=${ROWS}`);
  const { data, isMore, isReadingMore, more } = found;
  const oldest = data?.at(-1)?.started_utc;
  const isWhole =
    data !== undefined &&
    (!isMore ||
      (created_at !== undefined &&
        oldest !== undefined &&
        Date.parse(oldest) < Date.parse(created_at)));
  useEffect(() => {
    // After a page that did not come nobody asks again by himself, or a server that is down would be asked without an end.
    const mayAsk = found.error === null && !isReadingMore;
    if (data !== undefined && created_at !== undefined && !isWhole && mayAsk) more();
  });
  return {
    error: found.error,
    refetch: found.refetch,
    runs: isWhole ? data.filter((run) => run.candidate_id === candidate_id) : undefined,
  };
}

/** What a run says about one version (`python/harness_eval/arena/accounting.py`). Another shape says nothing. */
interface Totals {
  readonly firstTry: Tries;
  readonly tokens: number;
  readonly solved: number;
}
function totalsOf(report: unknown): Totals | null {
  if (typeof report !== "object" || report === null) return null;
  const { cells, solved_first_try, solved, tokens_per_success } = report as Record<string, unknown>;
  const numbers = [cells, solved_first_try, solved, tokens_per_success];
  if (!numbers.every((one): one is number => typeof one === "number" && Number.isFinite(one)))
    return null;
  const [of = 0, first = 0, all = 0, each = 0] = numbers;
  return { firstTry: { solved: first, of }, tokens: each * all, solved: all };
}

export interface Side {
  readonly firstTry: Tries | null;
  /** Tokens for each solved task. */
  readonly tokens: number | null;
}

/** Both versions over all runs of the change. One run whose report says nothing makes a sum of all of them unknown. */
export function useSides(
  runs: readonly ArenaRow[],
): { before: Side; after: Side } | "reading" | "unread" {
  const reports = useQueries({
    queries: runs.map(({ arena_run_id }) => {
      const path = `/arena/runs/${encodeURIComponent(arena_run_id)}`;
      return {
        queryKey: ["read", path],
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          get<MethodResults["arena.get_run"]>(path, { signal }),
      };
    }),
  });
  if (reports.some(({ data, error }) => data === undefined && error !== null)) return "unread";
  if (reports.some(({ data }) => data === undefined)) return "reading";
  const side = (arm: string): Side => {
    const all = runs.flatMap((run, at) =>
      armOf(run) === arm ? [totalsOf(reports[at]?.data?.report)] : [],
    );
    const known = all.filter((one) => one !== null);
    if (known.length === 0 || known.length < all.length) return { firstTry: null, tokens: null };
    const add = (of: (one: Totals) => number) => known.reduce((sum, one) => sum + of(one), 0);
    const solved = add((one) => one.solved);
    return {
      firstTry: { solved: add((one) => one.firstTry.solved), of: add((one) => one.firstTry.of) },
      tokens: solved === 0 ? null : add((one) => one.tokens) / solved,
    };
  };
  return { before: side(BEFORE), after: side(AFTER) };
}
