/**
 * What the harness has learned, as words for the prompt: the lines that help one model, and what corrections have taught in this project
 * (plan §7.3, §9.2). They are how-to rules, so together they get no more room than the setting for the model gives them.
 */
import { createHash } from "node:crypto";
import { type ContractTypes, decode, parseStrict } from "@harness/protocol";
import { type Files, RULE_FILE, RULE_PREFIX, textFor } from "@harness/runtime";
import { codeOf } from "../cause.ts";
import type { PartShelf, UsedPart } from "./in-use.ts";

export type Policy = ContractTypes["CompactionPolicy"];

/** How many tokens a text has at most. */
export type Count = (text: string) => Promise<number>;

const POLICY_FILE = "compaction.json";
/** The only form of a handoff that there is. */
const TEMPLATE = "handoff-1";
const HEADER = /^---\n[\s\S]*?\n---\n/u;

/** A model has the same short name here and in `python/harness_evolve/propose/part.py`: its own can have signs that no part may have. */
export const shortName = (modelId: string): string =>
  createHash("sha256").update(modelId).digest("hex").slice(0, 24);
export const policyId = (modelId: string): string => `context.for-${shortName(modelId)}`;
export const ruleId = (modelId: string): string => `rule.for-${shortName(modelId)}`;

/** The lines of one part, for this project and this model. */
export interface Lines {
  readonly id: string;
  readonly lines: readonly string[];
}

/** What gets into the prompt, and how many lines found no room. */
export interface Chosen {
  readonly rules: readonly Lines[];
  readonly leftOut: number;
}

export interface Learned {
  /** When the conversation is shortened and how much room the rules get. Null: as the profile of the model says. */
  readonly policy: Policy | null;
  /** Corrections of the person first, then what helps this model. */
  readonly rules: readonly Lines[];
  readonly used: readonly UsedPart[];
}

export async function learnedFor(given: {
  readonly shelf: PartShelf;
  readonly modelId: string;
  readonly projectId: string;
  readonly note: (text: string) => void;
}): Promise<Learned> {
  const { shelf, modelId, projectId, note } = given;
  const used: UsedPart[] = [];
  const rules: Lines[] = [];
  let policy: Policy | null = null;
  const settings = policyId(modelId);
  const wanted = [
    settings,
    ...shelf.ids.filter((id) => id.startsWith(RULE_PREFIX)),
    ruleId(modelId),
  ];
  for (const id of wanted) {
    try {
      const part = await shelf.read(id);
      if (part === null) continue;
      const { sha256, arm, files, is_edited } = part;
      const use: UsedPart = { id, sha256, arm, ...(is_edited === undefined ? {} : { is_edited }) };
      if (id === settings) policy = sha256 === null ? null : policyIn(files);
      else {
        const lines = sha256 === null ? [] : linesOf(id, files, projectId, is_edited === true);
        // A lesson of another project is none of this run's business.
        if (lines.length === 0 && id !== ruleId(modelId)) continue;
        if (lines.length > 0) rules.push({ id, lines });
      }
      used.push(use);
    } catch (error) {
      note(`${id} cannot be read (${codeOf(error)}), so this task goes without it`);
    }
  }
  return { policy, rules, used };
}

export function policyIn(files: Files): Policy {
  const text = files.get(POLICY_FILE)?.toString("utf8") ?? "";
  const policy = decode("CompactionPolicy", parseStrict(text));
  if (policy.template_id !== TEMPLATE)
    throw Object.assign(new Error("another form of a handoff"), { code: "ERR_PART" });
  return policy;
}

/** The lines that count in this project. A file that a person has changed by hand counts as it is, in the project of its lessons. */
export function linesOf(id: string, files: Files, projectId: string, isEdited = false): string[] {
  const own = id.startsWith(RULE_PREFIX)
    ? textFor({ artifact_id: id, kind: "prompt_module", files }, projectId)
    : bodyOf(files);
  const text = own !== null && isEdited ? bodyOf(files) : (own ?? "");
  return text.split("\n").filter((line) => line.trim() !== "");
}

const bodyOf = (files: Files): string =>
  (files.get(RULE_FILE)?.toString("utf8") ?? "").replace(HEADER, "");

/** As many lines as have room, in their order. The first one that does not fit ends it, so more room only ever adds lines at the end. */
export async function choose(
  rules: readonly Lines[],
  allowance: number,
  count: Count,
): Promise<Chosen> {
  const chosen: Lines[] = [];
  const all = rules.flatMap(({ id, lines }) => lines.map((line) => ({ id, line })));
  let [left, taken] = [allowance, 0];
  for (const { id, line } of all) {
    const size = await count(`${line}\n`);
    if (size > left) break;
    [left, taken] = [left - size, taken + 1];
    const last = chosen.at(-1);
    if (last?.id === id) chosen[chosen.length - 1] = { id, lines: [...last.lines, line] };
    else chosen.push({ id, lines: [line] });
  }
  return { rules: chosen, leftOut: all.length - taken };
}

/** Each part with what it is about, for the model. */
export const wordsOf = ({ rules }: Chosen): { id: string; text: string }[] =>
  rules.map(({ id, lines }) => ({
    id,
    text: [id.startsWith(RULE_PREFIX) ? TAUGHT : FOR_MODEL, ...lines].join("\n"),
  }));
const TAUGHT = "The user has taught this in this project with a correction:";
const FOR_MODEL = "This has helped with tasks like these:";
