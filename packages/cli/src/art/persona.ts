/** Who the program is for this person: the first words of their `SOUL.md` (plan H15). Only the person writes that file. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { oneLine } from "@harness/tools/text";

export interface Persona {
  readonly name: string | null;
  readonly words: string | null;
}

const LONGEST = 160;

/** Null when the person has no such file. Then nobody is made up. */
export async function readPersona(appHome: string): Promise<Persona | null> {
  let text: string;
  try {
    text = await readFile(join(appHome, "SOUL.md"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const lines = text.split(/\r?\n/);
  const first = lines.findIndex((line) => line.trim() !== "");
  const title = /^#\s+(.+)$/.exec(lines[first]?.trim() ?? "")?.[1];
  const rest = lines.slice(title === undefined ? Math.max(0, first) : first + 1);
  const from = rest.findIndex((line) => line.trim() !== "" && !line.startsWith("#"));
  const paragraph = from < 0 ? [] : rest.slice(from);
  const end = paragraph.findIndex((line) => line.trim() === "" || line.startsWith("#"));
  const words = oneLine((end < 0 ? paragraph : paragraph.slice(0, end)).join(" "), LONGEST);
  const name = title === undefined ? null : oneLine(title, 60);
  return name === null && words === "" ? null : { name, words: words === "" ? null : words };
}
