/**
 * Skills in the open `SKILL.md` format, read in place (plan §7.7): name and description. The text of a skill is opened by the
 * model when it uses it. What a skill asks for is shown to the person and gives no right.
 */
import { folded, oneLine } from "@harness/tools";
import { headed, textOf } from "./header.ts";
import { below, Source } from "./source.ts";

export interface FoundSkill {
  readonly name: string;
  readonly description: string;
  /** The folder of the skill. */
  readonly folder: string;
  readonly sha256: string;
  /** Its author wants it used only when a person names it. */
  readonly isOnlyByName: boolean;
  /** Tools that its text asks for. */
  readonly asksFor: string;
}

/** Where programs like this one keep the skills of a project. */
export const SKILL_FOLDERS = [".agents/skills", ".claude/skills"];
const NAME = /^[\p{L}\p{N}_](?:[\p{L}\p{N}_.-]*[\p{L}\p{N}_])?$/u;
const NAME_LETTERS = 64;
const DESCRIPTION_LETTERS = 1_024;

export async function skillsOf(
  source: Source,
  places: readonly string[] = SKILL_FOLDERS,
): Promise<FoundSkill[]> {
  const all: FoundSkill[] = [];
  for (const place of places) {
    for (const name of await source.folders(place)) {
      const skill = await skillAt(source, below(place, name));
      if (skill !== null) all.push(skill);
    }
  }
  return onlyClear(source, all);
}

export async function skillAt(source: Source, folder: string): Promise<FoundSkill | null> {
  const path = below(folder, "SKILL.md");
  const file = await source.text(path);
  if (file === null) return null;
  const said = headOfSkill(file.text);
  if (typeof said === "string") {
    source.note(path, said);
    return null;
  }
  return { ...said, folder, sha256: file.sha256 };
}

/** What the head of a `SKILL.md` says, or why it is no skill. */
export function headOfSkill(text: string): Omit<FoundSkill, "folder" | "sha256"> | string {
  const { head } = headed(text);
  const name = textOf(head, "name").normalize("NFC");
  const description = oneLine(textOf(head, "description"), DESCRIPTION_LETTERS);
  if (name.length > NAME_LETTERS || !NAME.test(name))
    return "it has no usable name, so it is no skill";
  if (description === "") return "it has no description, so nobody would know when to use it";
  return {
    name,
    description,
    isOnlyByName: /^(?:true|yes|on)$/i.test(textOf(head, "disable-model-invocation")),
    asksFor: oneLine(textOf(head, "allowed-tools"), 200),
  };
}

/** What a skill says, without its header. Null when it is not the text any more that was found. */
export async function skillText(
  root: string,
  { folder, sha256 }: Pick<FoundSkill, "folder" | "sha256">,
): Promise<string | null> {
  const file = await new Source(root).text(below(folder, "SKILL.md"));
  return file === null || file.sha256 !== sha256 ? null : headed(file.text).body.trim();
}

/** Two names that a person takes for the same one. */
export const sameName = (name: string): string => folded(name).replace(/[._]/g, "-");

/** The same skill at two places counts once. Two different ones with one name are both left out: nobody could say which is meant. */
function onlyClear(source: Source, all: readonly FoundSkill[]): FoundSkill[] {
  const clear: FoundSkill[] = [];
  for (const [, group] of Map.groupBy(all, ({ name }) => sameName(name))) {
    const [first] = group;
    if (first === undefined) continue;
    if (group.every(({ sha256 }) => sha256 === first.sha256)) {
      clear.push(first);
      continue;
    }
    const places = group.map(({ folder }) => folder);
    for (const folder of places) {
      const others = places.filter((other) => other !== folder).join(", ");
      source.note(
        folder,
        `another skill has the name ${first.name} too (${others}). None of them is used`,
      );
    }
  }
  return clear.sort((a, b) => (a.name < b.name ? -1 : 1));
}
