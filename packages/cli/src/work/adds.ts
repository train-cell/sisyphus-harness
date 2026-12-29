/**
 * What each source adds to the beginning of every request (plan §8.5: "what each plugin adds to the prompt"). The sizes are estimates
 * from the letters, because each model counts in its own way.
 */
import type { FoundSkill } from "@harness/importers";
import { estimateTokens } from "@harness/runtime";
import { deferredList, type SkillLine, skillList, type Tool } from "@harness/tools";

export interface Added {
  /** `core` is the program itself. Others are for example `mcp:github`, `skill:deploy` and `project words`. */
  readonly source: string;
  readonly tokens: number;
  /** How many of its tools the model can call at once. */
  readonly tools: number;
}

export interface Parts {
  /** Without the lists of tools and skills. */
  readonly core: string;
  readonly tools: readonly Tool[];
  readonly deferred: readonly Tool[];
  readonly skills: readonly SkillLine[];
  readonly words: readonly { readonly source: string; readonly text: string }[];
}

/** A skill of the project in the list of a run. */
export const skillLine = ({
  name,
  description,
  folder,
}: Pick<FoundSkill, "name" | "description" | "folder">): SkillLine => ({
  name,
  trigger: `${description} (read ${folder}/SKILL.md first)`,
});

/** The largest first. */
export function addedBy({ core, tools, deferred, skills, words }: Parts): Added[] {
  const texts = new Map<string, { bytes: number; tools: number }>();
  const add = (source: string, text: string, count = 0) => {
    const before = texts.get(source) ?? { bytes: 0, tools: 0 };
    const bytes = before.bytes + Buffer.byteLength(text);
    texts.set(source, { bytes, tools: before.tools + count });
  };
  add("core", core);
  for (const { source, name, description, parameters } of tools)
    add(source, JSON.stringify({ name, description, parameters }), 1);
  // Each source with the lines that it would have alone. The heading belongs to whoever is in the list.
  for (const source of new Set(deferred.map((tool) => tool.source)))
    add(source, deferredList(deferred.filter((tool) => tool.source === source)).text);
  for (const skill of skills) add(`skill:${skill.name}`, skillList([skill]).text);
  for (const { source, text } of words) if (text !== "") add(source, text);
  return [...texts]
    .map(([source, { bytes, tools }]) => ({ source, tokens: estimateTokens(bytes), tools }))
    .sort((a, b) => b.tokens - a.tokens || (a.source < b.source ? -1 : 1));
}
