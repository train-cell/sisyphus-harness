/** How the person says that several agents do a task (plan §8.3), and what comes of it before anything begins. */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  cardsOf,
  chooseWay,
  inOrder,
  MOST_WORKERS,
  type NewCard,
  ORCHESTRATION_FLAGS,
  OrchestratorError,
  type Plan,
  type Way,
  type WayChoice,
} from "@harness/orchestrator";
import { BRAND } from "@harness/protocol";
import type { TaskContract } from "@harness/runtime";
import { type Given, textOf } from "../arguments.ts";
import { messageOf } from "../cause.ts";
import { UsageError } from "../errors.ts";
import type { FeatureFlag } from "../work/flags.ts";
import { GIVE_HELP, GIVE_OPTIONS, givenOut } from "./give.ts";

export const WAY_OPTIONS = {
  single: { type: "boolean" },
  "plan-first": { type: "boolean" },
  part: { type: "string", multiple: true },
  split: { type: "boolean" },
  script: { type: "string" },
  planner: { type: "string" },
  ...GIVE_OPTIONS,
} as const;

export const WAY_HELP = `  --plan-first        a strong model plans and reviews, and the model of the task does the work
  --part "PATH: WHAT" a part of the task that one agent does by itself. Give it once for each part. Several paths have a comma between them
${GIVE_HELP}
  --split             the same, and a model finds the parts. When there are none, one agent does it
  --script FILE       a script of yours leads the agents
  --single            one agent, also when a flag says something else for this model
  --planner NAME      PROVIDER/MODEL that plans, splits, and looks at changes a second time
Several agents work in copies of the project, and what was accepted is on a branch of its own. Each way has a flag, and all are off:
${Object.values(ORCHESTRATION_FLAGS)
  .map(({ flag_id }) => `  ${flag_id}`)
  .join("\n")}`;

/** The way that somebody has typed, or null. */
export function askedWay(given: Pick<Given, "options">): Way | null {
  const { options } = given;
  const isTyped = (name: keyof typeof WAY_OPTIONS) => {
    const value = options[name];
    return Array.isArray(value) ? value.length > 0 : value !== undefined && value !== false;
  };
  const found: Way[] = [
    ...(isTyped("single") ? (["single"] as const) : []),
    ...(isTyped("plan-first") ? (["planned"] as const) : []),
    ...(isTyped("part") || isTyped("split") ? (["parallel"] as const) : []),
    ...(isTyped("script") ? (["scripted"] as const) : []),
  ];
  if (found.length > 1 || (isTyped("part") && isTyped("split")))
    throw new UsageError(
      "a task is worked on in one way: --single, --plan-first, --part, --split or --script",
    );
  return found[0] ?? null;
}

export interface WayWanted {
  /** What the person has typed. */
  readonly given: Pick<Given, "options">;
  /** The folder in which the person is. */
  readonly cwd: string;
  readonly modelId: string;
  readonly rows: readonly FeatureFlag[];
  /** False for a run that may change nothing. */
  readonly changes: boolean;
  /** True when the conversation has runs already. */
  readonly goesOn: boolean;
  readonly goal: string;
  /** False while the project has something that no commit has, because a copy would not have it. */
  readonly isCommitted: boolean;
  readonly contract: Pick<TaskContract, "project" | "editable_scope">;
}

export interface Chosen {
  readonly choice: WayChoice;
  /** Null for one agent. */
  readonly plan: Plan | null;
}

/** Everything that can be wrong with it is said here, before a copy is made or a model is asked. */
export async function wayOf(wanted: WayWanted): Promise<Chosen> {
  const { given, cwd, modelId, rows, changes, goesOn, contract, goal, isCommitted } = wanted;
  const asked = askedWay(given);
  // Without parts of the person this refuses `--give`, whatever the way is.
  if (given.options.part === undefined) givenOut(null, given);
  if (asked !== null && asked !== "single" && !changes)
    throw new UsageError("a plan changes nothing, and one agent makes it");
  try {
    const mayList = asked === null && !goesOn && isCommitted;
    const listed = mayList ? await listedParts(goal, contract) : [];
    const wish = { asked, modelId, rows, changes, listed: listed.length };
    const choice = chooseWay(wish, switchOn);
    const { way, by } = choice;
    if (by === "task") return { choice, plan: { way: "parallel", parts: listed } };
    if (goesOn && needsParts(way))
      throw new UsageError(
        "parts and scripts begin with what is in the last commit, so they need a conversation of their own. Leave out --continue and --session",
      );
    if (way === "planned") return { choice, plan: { way } };
    if (way === "scripted") return { choice, plan: { way, script: await scriptIn(given, cwd) } };
    if (way === "single") return { choice, plan: null };
    const typed = given.options.part;
    const parts = Array.isArray(typed) ? await cardsOf(typed.map(partIn), contract) : null;
    if (parts?.length === 1)
      throw new UsageError("one part is the whole task. Leave out --part, or name another one");
    return { choice, plan: { way, parts: givenOut(parts, given) } };
  } catch (error) {
    if (error instanceof OrchestratorError) throw new UsageError(error.message);
    throw error;
  }
}

/** Such a task works in a copy of the project, because its parts come together there one after the other. */
export const needsParts = (way: Way): boolean => way === "parallel" || way === "scripted";

const switchOn = ({ flag_id }: { readonly flag_id: string }): string =>
  `Switch it on with: ${BRAND.command} flags set ${flag_id} on`;

/** `docs/guide, README.md: explain the new option` */
function partIn(typed: string, at: number): unknown {
  const [, places, goal] = /^([^:]+):\s+([\s\S]+)$/.exec(typed.trim()) ?? [];
  if (places === undefined || goal === undefined)
    throw new UsageError(
      `--part takes "PATH: WHAT", for example "docs: explain the new option", and not "${typed}"`,
    );
  return { id: `part-${at + 1}`, goal, scope: places.split(",") };
}

const ITEM = /^\s*(?:[-*•]|\d+[.)])\s/;
/** `- docs/guide, README.md: explain the new option`, also with a number and with `code` around the places. */
const LISTED = /^\s*(?:[-*•]|\d+[.)])\s+([^:]+):\s+(\S.*)$/;

/**
 * The parts that a task lists by itself, each with places that no other one has. Everything that could mean something else (an item
 * without a place, two parts that share one, a place outside of the task) makes it a task for one agent.
 */
export async function listedParts(
  goal: string,
  contract: Pick<TaskContract, "project" | "editable_scope">,
): Promise<readonly NewCard[]> {
  const items = goal.split("\n").filter((line) => ITEM.test(line));
  if (items.length < 2 || items.length > MOST_WORKERS) return [];
  const parts = items.map((line, at) => {
    const [, places = "", what = ""] = LISTED.exec(line) ?? [];
    const scope = places.split(",").map((place) => place.trim().replace(/^`(.*)`$/, "$1"));
    return { id: `part-${at + 1}`, goal: what, scope };
  });
  const { root } = contract.project;
  const isPlace = (name: string) =>
    /^\S+$/.test(name) && (/\/|\.\w+$/.test(name) || existsSync(join(root, name)));
  if (!parts.every(({ goal: what, scope }) => what !== "" && scope.every(isPlace))) return [];
  try {
    const cards = await cardsOf(parts, contract);
    return inOrder(cards).every(({ behind }) => behind.length === 0) ? cards : [];
  } catch (error) {
    if (error instanceof OrchestratorError) return [];
    throw error;
  }
}

const MOST_LETTERS = 200_000;

async function scriptIn(given: Pick<Given, "options">, cwd: string): Promise<string> {
  const file = textOf(given, "script") ?? "";
  let script: string;
  try {
    script = await readFile(resolve(cwd, file), "utf8");
  } catch (error) {
    throw new UsageError(`the script cannot be read: ${messageOf(error)}`);
  }
  if (script.trim() === "") throw new UsageError(`${file} is empty`);
  if (script.length > MOST_LETTERS) throw new UsageError(`${file} is too long for a script`);
  return script;
}

const WORDS: Readonly<Record<Exclude<Way, "single">, (planner: string, worker: string) => string>> =
  {
    planned: (planner, worker) => `${planner} plans and reviews, and ${worker} does the work`,
    parallel: (_planner, worker) =>
      `several agents work on parts of it at the same time, with ${worker}`,
    scripted: (_planner, worker) => `your script leads the agents, and they work with ${worker}`,
  };

/** One line before it begins: how it is worked on, and who has said so. */
export const wayText = ({ way, why }: WayChoice, planner: string | null, worker: string): string =>
  way === "single"
    ? "one agent does it"
    : `${WORDS[way](planner ?? worker, worker)}, because ${why}`;
