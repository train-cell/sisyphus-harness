/**
 * Triggered rules, one Markdown file each (plan §7.6). Here they are only read. Whether a rule makes sense, and when it wakes, is
 * decided where the answers of the model are read along (`@harness/context`).
 */
import { headed, textOf } from "./header.ts";
import type { Source } from "./source.ts";

export interface FoundRule {
  readonly path: string;
  readonly name: string;
  readonly triggers: readonly string[];
  readonly where: string;
  readonly tools: readonly string[];
  readonly quotes: string;
  readonly text: string;
}

/** Where a project keeps its rules, beside its skills. */
export const PROJECT_RULES = ".agents/rules";

export async function rulesOf(source: Source, place: string): Promise<FoundRule[]> {
  const rules: FoundRule[] = [];
  for (const name of await source.files(place, 0)) {
    if (!name.endsWith(".md") || name === "README.md") continue;
    const file = await source.text(place === "" ? name : `${place}/${name}`);
    if (file === null) continue;
    const { head, body } = headed(file.text);
    const list = (member: string) => {
      const value = head.get(member) ?? [];
      return (typeof value === "string" ? [value] : value).filter((item) => item !== "");
    };
    rules.push({
      path: file.path,
      name: textOf(head, "name"),
      triggers: list("triggers"),
      where: textOf(head, "where"),
      tools: list("tools"),
      quotes: textOf(head, "quotes"),
      text: body.trim(),
    });
  }
  return rules;
}
