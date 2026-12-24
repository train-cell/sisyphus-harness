/**
 * Commands of a project: a text that the person sends by its name, `/review 12` (plan §7.7). The text comes from a file, the
 * order from the person. Nothing in the file runs by itself.
 */
import { oneLine } from "@harness/tools";
import { headed, textOf } from "./header.ts";
import { below, type Source } from "./source.ts";

export interface FoundCommand {
  /** With `:` between folders, as it is typed after the `/`. */
  readonly name: string;
  readonly description: string;
  readonly argumentHint: string;
  readonly path: string;
  readonly sha256: string;
  readonly body: string;
}

export const COMMAND_FOLDERS = [".agents/commands", ".claude/commands"];
const DEPTH = 3;
const NAME = /^[\p{L}\p{N}_](?:[\p{L}\p{N}_.:-]*[\p{L}\p{N}_])?$/u;

export async function commandsOf(
  source: Source,
  places: readonly string[] = COMMAND_FOLDERS,
): Promise<FoundCommand[]> {
  const found = new Map<string, FoundCommand>();
  for (const place of places) {
    for (const file of await source.files(place, DEPTH)) {
      if (!file.endsWith(".md")) continue;
      const command = await commandAt(source, below(place, file), file);
      if (command === null) continue;
      const other = found.get(command.name);
      if (other === undefined) found.set(command.name, command);
      else if (other.sha256 !== command.sha256)
        source.note(command.path, `the command ${command.name} is taken from ${other.path}`);
    }
  }
  return [...found.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
}

async function commandAt(source: Source, path: string, file: string): Promise<FoundCommand | null> {
  const text = await source.text(path);
  if (text === null) return null;
  const name = file.slice(0, -".md".length).split("/").join(":").normalize("NFC");
  const { head, body } = headed(text.text);
  if (!NAME.test(name) || body.trim() === "") {
    source.note(path, "it has no usable name or no text, so it is no command");
    return null;
  }
  if (/(?:^|\s)!`[^`]+`/m.test(body))
    source.note(
      path,
      "it wants to run commands before it is sent. They stay text, and the model can ask for them",
    );
  if (head.has("allowed-tools"))
    source.note(path, "it asks for tools. A file gives no right, so this has no effect");
  const first = body.split("\n").find((line) => line.trim() !== "") ?? "";
  return {
    name,
    description: oneLine(textOf(head, "description") || first.replace(/^#+\s*/, ""), 200),
    argumentHint: oneLine(textOf(head, "argument-hint"), 100),
    path: text.path,
    sha256: text.sha256,
    body: body.trim(),
  };
}

/** The text with what the person has typed behind the name. */
export function withArguments({ body }: Pick<FoundCommand, "body">, typed: string): string {
  const words = [...typed.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(
    ([, double, single, bare]) => double ?? single ?? bare ?? "",
  );
  // One pass over the text of the file, so that a `$1` that the person has typed stays what it is.
  let isUsed = false;
  const text = body.replace(/\$(ARGUMENTS|[1-9])(?!\d)/g, (_all, which: string) => {
    isUsed = true;
    return which === "ARGUMENTS" ? typed : (words[Number(which) - 1] ?? "");
  });
  return isUsed || typed.trim() === "" ? text : `${text}\n\nArguments: ${typed}`;
}
