/** `changelog`: the newest part of CHANGELOG.md, the file that the program ships with (M1.9 f-terminal §9). */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { visible } from "@harness/tools/text";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";

/** Beside the sources of the program: four folders up from `commands` is the root of the checkout, and of the archive. */
export const CHANGELOG = fileURLToPath(new URL("../../../../CHANGELOG.md", import.meta.url));

/** The newest part: from its first heading to the next heading of the same size. Nothing when there is no heading. */
export function newestPart(text: string): { title: string; text: string } {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.startsWith("## "));
  if (start === -1) return { title: "", text: "" };
  const next = lines.findIndex((line, at) => at > start && line.startsWith("## "));
  const part = lines
    .slice(start, next === -1 ? undefined : next)
    .join("\n")
    .trimEnd();
  const title = (lines[start] ?? "").replace(/^## /, "").trim();
  return { title, text: visible(part) };
}

export const changelog: Command = {
  name: "changelog",
  places: [],
  options: {},
  summary: "the newest part of the changelog of this program",
  help: `  --json   the part as one value, with its title and its text
The part begins with its heading and ends before the next one.`,
  async run({ output }: Invocation): Promise<ExitCode> {
    const text = await readFile(CHANGELOG, "utf8").catch((error: NodeJS.ErrnoException) => {
      // Only a file that is not there is a message; any other fault is the program's own and is shown as it is.
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (text === null) throw new UsageError("the changelog is not beside this program");
    const part = newestPart(text);
    if (part.text === "") throw new UsageError("the changelog has no part yet");
    output.result(part, () => part.text);
    return EXIT.success;
  },
};
