/** Name and trigger of the skills in a folder, from the head of each `SKILL.md`. The body is not read. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { systemCodeOf, ToolError } from "../errors.ts";
import type { SkillLine } from "./lists.ts";

/** Without the folder there are no skills. A skill without a head is an error: nobody would ever find it. */
export function skillsIn(folder: string): SkillLine[] {
  let names: string[];
  try {
    names = readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch (error) {
    if (systemCodeOf(error) === "ENOENT") return [];
    throw error;
  }
  return names.sort().map((name) => {
    const text = readFileSync(join(folder, name, "SKILL.md"), "utf8");
    const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
    const trigger = /^description:[ \t]*(["']?)(.+?)\1[ \t]*$/m.exec(head)?.[2];
    if (trigger === undefined) {
      throw new ToolError("ERR_SKILL_HEAD", `the skill ${name} has no line with a description`);
    }
    return { name, trigger };
  });
}
