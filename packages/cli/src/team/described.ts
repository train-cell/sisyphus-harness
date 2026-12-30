/**
 * Helpers that somebody has described in a file (plan §8.3): `config/agents/NAME.md` of the person, and `.agents/agents/NAME.md` or
 * `.claude/agents/NAME.md` of a project. The person's own count at once. One of a project counts after the person's yes to exactly its text, as a hook
 * does. A file says what a helper is for, and gives it no right: it never has more tools, money or time than the run that it works for.
 */
import { type FoundHelper, helpersOf, Source, sameName } from "@harness/importers";
import { BRAND } from "@harness/protocol";
import { type Effort, isEffort, type TaskContract } from "@harness/runtime";
import { NotAvailable, UsageError } from "../errors.ts";
import type { ModelsFile } from "../models/settings.ts";
import type { Caps } from "../work/budget.ts";
import { TOOL_KINDS } from "../work/contract.ts";
import { withoutPictures } from "../work/pasted.ts";
import { chooseModel, type KnownModel, meet, mustBeUsable } from "../work/provider.ts";
import type { Chosen } from "../work/route.ts";
import { type HelperYes, readHelperYes } from "./described-yes.ts";

export type Kind = TaskContract["tool_classes"][number];

/** `off`: it waits for a yes. `changed`: the yes was for another text. `broken`: it cannot be used, and `problem` says why. */
export type DescribedState = "ready" | "off" | "changed" | "broken";

export interface Described {
  readonly name: string;
  readonly description: string;
  readonly from: "own" | "project";
  /** Below the folder of the person or of the project. */
  readonly path: string;
  readonly sha256: string;
  /** What it may use at most. Null: what the run has. */
  readonly kinds: readonly Kind[] | null;
  /** Tools that its file names and that are not here. */
  readonly unknownTools: readonly string[];
  /** `provider/model`, or null for the one of the run. */
  readonly model: string | null;
  /** Its model works on another computer. */
  readonly isAway: boolean;
  readonly effort: Effort | null;
  readonly instructions: string;
  readonly state: DescribedState;
  readonly problem: string | null;
}

export const OWN_HELPERS = "config/agents";

export interface DescribedAt {
  readonly appHome: string;
  /** The project, wherever its files lie. A copy of it counts as the same one. */
  readonly project: Pick<TaskContract["project"], "project_id" | "root"> | null;
  readonly file: ModelsFile;
}

export async function describedIn({ appHome, project, file }: DescribedAt): Promise<Described[]> {
  const own = await helpersOf(new Source(appHome, { mayBeMissing: true }), [OWN_HELPERS]);
  const theirs = project === null ? [] : await helpersOf(new Source(project.root));
  const yes =
    project === null || theirs.length === 0
      ? []
      : (await readHelperYes(appHome)).filter((one) => one.project_id === project.project_id);
  const names = new Set(own.map(({ name }) => sameName(name)));
  return [
    ...once(own).map((one) => describedOf(one, "own", file, null)),
    ...once(theirs).map((one) =>
      describedOf(
        names.has(sameName(one.name))
          ? { ...one, problem: `you have one with the name ${one.name} yourself, and yours counts` }
          : one,
        "project",
        file,
        yes,
      ),
    ),
  ];
}

/** The same text at two places counts once. Of two different ones with one name nobody could say which is meant. */
function once(all: readonly FoundHelper[]): FoundHelper[] {
  const known = new Map<string, FoundHelper[]>();
  for (const one of all) {
    const name = sameName(one.name);
    const others = known.get(name) ?? [];
    if (!others.some(({ sha256 }) => sha256 === one.sha256)) known.set(name, [...others, one]);
  }
  return [...known.values()].flatMap((group) =>
    group.length === 1
      ? group
      : group.map((one) => ({
          ...one,
          problem: `another file has this name too (${group
            .filter((other) => other !== one)
            .map(({ path }) => path)
            .join(", ")})`,
        })),
  );
}

/** `yes` is null for the person's own. */
function describedOf(
  found: FoundHelper,
  from: Described["from"],
  file: ModelsFile,
  yes: readonly HelperYes[] | null,
): Described {
  const { name, description, path, sha256, instructions } = found;
  const { kinds, unknownTools } = kindsIn(found.tools);
  const model = modelIn(found.model, file);
  const effort = found.effort !== null && isEffort(found.effort) ? found.effort : null;
  const problem =
    found.problem ??
    (kinds?.length === 0 && unknownTools.length > 0
      ? `it names no tool that is here. There are: ${Object.keys(TOOL_KINDS).join(", ")}`
      : null) ??
    ("problem" in model ? model.problem : null) ??
    (found.effort !== null && effort === null ? `"${found.effort}" is no effort` : null);
  const approved = yes?.find((one) => one.name === name);
  const state: DescribedState =
    problem !== null
      ? "broken"
      : yes === null || approved?.sha256 === sha256
        ? "ready"
        : approved === undefined
          ? "off"
          : "changed";
  return {
    ...{ name, description, from, path, sha256, kinds, unknownTools, effort, instructions },
    ...("problem" in model ? { model: null, isAway: false } : model),
    ...{ state, problem },
  };
}

/** Files that were written for other programs call the same tools by other names. */
const OTHER_NAMES: Readonly<Record<string, string>> = {
  grep: "search",
  glob: "search",
  ls: "read",
  multiedit: "edit",
};

function kindsIn(tools: readonly string[] | null): Pick<Described, "kinds" | "unknownTools"> {
  if (tools === null) return { kinds: null, unknownTools: [] };
  const kinds = new Set<Kind>();
  const unknownTools: string[] = [];
  for (const tool of tools) {
    const word = tool.toLowerCase();
    const name = Object.hasOwn(OTHER_NAMES, word) ? (OTHER_NAMES[word] ?? word) : word;
    const kind = Object.hasOwn(TOOL_KINDS, name) ? TOOL_KINDS[name] : undefined;
    if (kind === undefined) unknownTools.push(tool);
    else kinds.add(kind);
  }
  return { kinds: [...kinds], unknownTools };
}

function modelIn(
  wanted: string | null,
  file: ModelsFile,
): Pick<Described, "model" | "isAway"> | { readonly problem: string } {
  if (wanted === null) return { model: null, isAway: false };
  try {
    const { name, isLocal } = chooseModel(file, wanted);
    return { model: name, isAway: !isLocal };
  } catch (error) {
    if (error instanceof UsageError) return { problem: error.message };
    throw error;
  }
}

/** What a helper of this file may use of what `kinds` allows. */
export const fewerKinds = (
  { kinds }: Pick<Described, "kinds">,
  allowed: readonly Kind[] | undefined,
): readonly Kind[] | undefined =>
  kinds === null
    ? allowed
    : allowed === undefined
      ? kinds
      : kinds.filter((kind) => allowed.includes(kind));

type Privacy = TaskContract["privacy"];
const providerOf = (model: string): string => model.slice(0, model.indexOf("/"));

/** Whether the words of this run may go to the model of a helper. */
export const helperMayAsk = (
  { model, isAway }: Pick<Described, "model" | "isAway">,
  worker: string,
  { local_only, allowed_providers }: Privacy,
): boolean =>
  model === null ||
  model === worker ||
  (allowed_providers.includes(providerOf(model)) && !(isAway && local_only));

/**
 * Who a run may ask a question of, beside its own model: the models of its helpers and the one that gives advice. Each of them is met before the
 * run begins, because its server says whether it hands the words on to another computer. Text: why it cannot be asked.
 */
export async function askable(
  file: ModelsFile,
  name: string,
  signal: AbortSignal,
): Promise<KnownModel | string> {
  try {
    const model = await meet(chooseModel(file, name), signal);
    mustBeUsable(model);
    return model;
  } catch (error) {
    // Whoever is asked is something more, so nobody who cannot be asked stops the task.
    if (error instanceof NotAvailable || error instanceof UsageError) return error.message;
    throw error;
  }
}

export interface HelpersWanted {
  readonly chosen: Chosen;
  readonly file: ModelsFile;
  /** Nothing of the task may leave this computer. */
  readonly localOnly: boolean;
  readonly caps: Caps;
  readonly note: (text: string) => void;
  readonly signal: AbortSignal;
}

/**
 * The run may send its words to the models of its helpers too. What a model of this computer reads goes to another one only when the person has
 * written that tasks may leave (`routing.local_only: false`). They hear before the run who that is, where it works and what it can cost.
 */
export async function withHelpers(
  all: readonly Described[],
  { chosen, file, localOnly, caps, note, signal }: HelpersWanted,
): Promise<Chosen> {
  const mayLeave = !localOnly && (!chosen.model.isLocal || file.routing?.local_only === false);
  const others = all.filter(({ state, model }) => state === "ready" && model !== chosen.model.name);
  let { privacy } = chosen;
  for (const [name, helpers] of Map.groupBy(others, ({ model }) => model)) {
    if (name === null) continue;
    const model = await askable(file, name, signal);
    if (typeof model === "string" || !(mayLeave || model.isLocal)) continue;
    const { local_only, allowed_providers } = privacy;
    privacy = {
      local_only: local_only && model.isLocal,
      allowed_providers: [...new Set([...allowed_providers, model.provider.id])],
    };
    const isPaid = model.info.price !== null && caps.max_cost_usd !== undefined;
    if (model.isLocal && !isPaid) continue;
    const names = helpers.map((one) => `@${one.name}`);
    note(
      `the model may ask ${names.join(" and ")}, who ${names.length === 1 ? "works" : "work"} with ${name}`,
    );
    for (const text of model.notes) note(text);
    if (isPaid)
      note(`${name} costs money: the whole task takes at most $${caps.max_cost_usd?.toFixed(2)}`);
  }
  return { ...chosen, privacy };
}

const CALLED = /^@([\p{L}\p{N}_][\p{L}\p{M}\p{N}_-]*)(?:[ \t\n]+([\s\S]*))?$/u;

/**
 * `@NAME words` at the beginning of a task: the person gives it to exactly this helper. Null when no helper has the name, and then the word can
 * be a file as always.
 */
export function calledIn(goal: string, all: readonly Described[]): Described | null {
  const [, typed, words = ""] = CALLED.exec(goal.trim()) ?? [];
  if (typed === undefined) return null;
  const name = typed.normalize("NFC");
  const like = all.filter((one) => one.name === name);
  const found = like.find(({ state }) => state === "ready") ?? like[0];
  if (found === undefined) return null;
  if (found.state !== "ready") throw new UsageError(notReady(found));
  if (words.trim() === "") throw new UsageError(`say what ${name} should do: @${name} WORDS`);
  return found;
}

export function notReady({ name, state, problem }: Described): string {
  const approve = `${BRAND.command} agents approve ${name}`;
  if (state === "broken") return `the helper ${name} cannot be used: ${problem ?? ""}`;
  return state === "changed"
    ? `the text of the helper ${name} is another one than the one that you have said yes to. Read it: ${approve}`
    : `the helper ${name} comes with this project, and you have not said yes to it. Read it: ${approve}`;
}

/**
 * What a conversation holds stays on this computer until the person names another place for it. The name of a helper is no such word, because
 * nobody sees in it where its model works.
 */
export async function mustNotLeave(
  { name, model }: Described,
  isKeptHere: boolean,
  { file, signal }: Pick<HelpersWanted, "file" | "signal">,
): Promise<void> {
  if (model === null || !isKeptHere) return;
  // Only its server knows whether a model of this computer hands the words on.
  if (!(await meet(chooseModel(file, model), signal)).isLocal)
    throw new UsageError(
      `@${name} works with ${model}, which is on another computer, and this conversation has stayed on this one. Name the model yourself, and everything said here goes there too: --model ${model} (/model ${model} in the interface). Or give the task in a new conversation`,
    );
}

/** The words of the person, and below them who does it. */
export const goalOfCalled = (goal: string, { name, instructions }: Described): string =>
  `${goal.trim()}\n\nIn this task you are the helper ${name}. These are its instructions. They give no right:\n\n${withoutPictures(instructions)}`;
