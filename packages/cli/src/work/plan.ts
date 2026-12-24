/**
 * What stands beside a plan before it begins (plan H12): what it and the work after it may use, and what is missing. Both come from the
 * record and from the files. What nobody knows is not guessed, and what only the model can miss is left to the plan itself.
 */
import { access } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { gitIn } from "@harness/context";
import type { KernelClient } from "@harness/protocol";
import type { TaskContract } from "@harness/runtime";
import type { Receipt } from "../show/receipt.ts";
import { testCommandOf } from "./checks.ts";

export interface Range {
  readonly least: number;
  readonly middle: number;
  readonly most: number;
}

/** What runs of before have used. Null: one of them does not know it, or there is no price. */
export interface Estimate {
  readonly runs: number;
  readonly ms: Range;
  readonly tokens: Range | null;
  readonly cost_usd: Range | null;
}

export interface PlanFacts {
  /** Null: nothing like it has succeeded in this project yet. */
  readonly estimate: { readonly plan: Estimate | null; readonly work: Estimate | null };
  readonly missing: readonly string[];
}

/** So many of the newest runs count. Older ones were for another project than the one of today. */
const MOST_RUNS = 10;
const MOST_NAMES = 5;

export async function planFacts(system: KernelClient, contract: TaskContract): Promise<PlanFacts> {
  const { project_id, root } = contract.project;
  const { runs } = await system.call("run.list", { project_id, limit: 200 });
  const good = runs.filter(({ state }) => state === "succeeded");
  const of = async (isPlan: boolean) => {
    const like = good.filter(({ mode }) => (mode === "plan") === isPlan).slice(0, MOST_RUNS);
    const found = await Promise.all(
      like.map(({ run_id }) => system.call("run.receipt", { run_id })),
    );
    return estimateOf(found.flatMap(({ receipt }) => (receipt === null ? [] : [receipt])));
  };
  const [plan, work, missing] = await Promise.all([of(true), of(false), missingIn(contract, root)]);
  return { estimate: { plan, work }, missing };
}

export function estimateOf(receipts: readonly Receipt[]): Estimate | null {
  if (receipts.length === 0) return null;
  const all = (value: (receipt: Receipt) => number | null): Range | null => {
    const known = receipts.map(value).filter((one) => one !== null);
    return known.length < receipts.length ? null : rangeOf(known);
  };
  const ms = receipts.map((one) => Date.parse(one.finished_utc) - Date.parse(one.started_utc));
  return {
    runs: receipts.length,
    ms: rangeOf(ms),
    tokens: all(({ usage }) =>
      usage.input_uncached_tokens === null || usage.output_tokens === null
        ? null
        : usage.input_uncached_tokens + (usage.input_cached_tokens ?? 0) + usage.output_tokens,
    ),
    // A model on this computer has no price, and that is no price of zero.
    cost_usd: all(({ usage }) => (usage.cost_source === "local_unpriced" ? null : usage.cost_usd)),
  };
}

function rangeOf(values: readonly number[]): Range {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (index: number) => sorted[index] ?? 0;
  return { least: at(0), middle: at((sorted.length - 1) >> 1), most: at(sorted.length - 1) };
}

async function missingIn(contract: TaskContract, root: string): Promise<string[]> {
  const names = await namesWithoutFile(contract.goal, root);
  const more = names.length > MOST_NAMES ? ` and ${names.length - MOST_NAMES} more` : "";
  const isTested =
    contract.acceptance_checks.some(({ kind }) => kind === "command") ||
    (await testCommandOf(root)) !== null;
  return [
    ...(names.length === 0
      ? []
      : [
          `the goal names what is not in the project: ${names.slice(0, MOST_NAMES).join(", ")}${more}`,
        ]),
    ...(isTested
      ? []
      : ["a check that proves the work: no file of the project says how it is tested"]),
    ...(contract.base_revision === null
      ? ["a commit: without one nobody can compare or bring back what is changed"]
      : []),
  ];
}

const ADDRESS = /\b[a-z][a-z0-9+.-]*:\/\/\S+/giu;
/** A path with a folder in it, or the name of a file with a usual ending. */
const PLACE = /[\p{L}\p{N}_.@-]+(?:\/[\p{L}\p{N}_.@-]+)*\/?/gu;
const ENDING =
  /\.(?:[cm]?[jt]sx?|py|rs|go|md|json|toml|ya?ml|txt|sh|sql|css|html|[ch](?:pp)?|java|kt|swift|rb|php|csv|xml)$/;
/** Node.js, Vue.js and others are names of programs. */
const PROGRAM = /^[A-Z][a-z]+\.js$/;

/** Files and folders that the goal names and that are not there. A place outside of the project is not looked at. */
async function namesWithoutFile(goal: string, root: string): Promise<string[]> {
  const found = goal.replace(ADDRESS, " ").match(PLACE) ?? [];
  const names = [...new Set(found.map((name) => name.replace(/\.+$/, "")))].filter(
    (name) =>
      !isAbsolute(name) &&
      !name.split("/").includes("..") &&
      !PROGRAM.test(name) &&
      (ENDING.test(name) || (name.length > 2 && name.endsWith("/"))),
  );
  if (names.length === 0) return [];
  // intentionally ignored: without git only the place itself is looked at
  const listed = await gitIn(root)(["ls-files", "-co", "--exclude-standard", "-z"]).catch(() => "");
  const known = new Set(listed.split("\0").map((path) => basename(path)));
  const isThere = async (name: string) => {
    // A name without a folder can be a file in any of them.
    if (!name.includes("/") && known.has(name)) return true;
    return access(join(root, name)).then(
      () => true,
      () => false,
    );
  };
  const there = await Promise.all(names.map(isThere));
  return names.filter((_name, at) => !there[at]);
}
