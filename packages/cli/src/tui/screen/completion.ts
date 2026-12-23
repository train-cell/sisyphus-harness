/** What Tab offers: the commands with what comes after them, and files of the project. */
import { type AutocompleteItem, CombinedAutocompleteProvider } from "@earendil-works/pi-tui";
import type { Completion } from "../slash.ts";

/** Words that a command takes. Everything else is free text. */
const TAKES: Readonly<Record<string, readonly string[]>> = {
  mode: ["ask", "plan", "accept-edits", "worktree"],
  budget: ["small", "balanced", "large"],
  background: ["on", "off"],
};

export function completionFor(
  known: readonly Completion[],
  root: string,
  changed: () => readonly string[],
): CombinedAutocompleteProvider {
  // A name of two words is offered after its first one.
  const [single, double] = [false, true].map((isDouble) =>
    known.filter(({ name }) => name.includes(" ") === isDouble),
  );
  const commands = (single ?? []).map(({ name, takes, summary }) => {
    const words = (): AutocompleteItem[] => [
      ...(double ?? [])
        .filter((other) => other.name.startsWith(`${name} `))
        .map((other) => itemOf(other.name.slice(name.length + 1), other.summary)),
      ...(TAKES[name] ?? []).map((word) => itemOf(word)),
      ...(name === "diff" ? changed().map((path) => itemOf(path)) : []),
    ];
    return {
      name,
      description: summary,
      ...(takes === "" ? {} : { argumentHint: takes }),
      getArgumentCompletions: (typed: string) => {
        const found = words().filter(({ value }) => value.startsWith(typed));
        return found.length === 0 ? null : found;
      },
    };
  });
  return new CombinedAutocompleteProvider(commands, root, null);
}

const itemOf = (value: string, description?: string): AutocompleteItem => ({
  value,
  label: value,
  ...(description === undefined ? {} : { description }),
});
