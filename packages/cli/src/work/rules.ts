/**
 * The triggered rules of a run: those that come with the program, those of the person and those of the project (plan §7.6). They are
 * read only when the feature is on, and the model hears of one only when its words appear in an answer.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type ContextFlags, RuleWatch, usableRules } from "@harness/context";
import { PROJECT_RULES, rulesOf, Source } from "@harness/importers";

const WITH_THE_PROGRAM = resolve(fileURLToPath(import.meta.url), "../../../../../defaults");
/** The same name in both: below the defaults of the program and below the app home. */
const RULES = "rules";

export interface RuleWatchOptions {
  readonly appHome: string;
  readonly root: string;
  readonly flags: ContextFlags;
  readonly note: (text: string) => void;
}

/** Null: nobody reads along. */
export async function ruleWatch(options: RuleWatchOptions): Promise<RuleWatch | null> {
  const { appHome, root, flags, note } = options;
  if (!flags.isOn("triggered_rules")) return null;
  const places = [
    { origin: "program", source: new Source(WITH_THE_PROGRAM), place: RULES },
    { origin: "person", source: new Source(appHome, { mayBeMissing: true }), place: RULES },
    { origin: "project", source: new Source(root), place: PROJECT_RULES },
  ] as const;
  const groups = await Promise.all(
    places.map(async ({ origin, source, place }) => ({
      origin,
      files: await rulesOf(source, place),
    })),
  );
  for (const { source } of places)
    for (const { path, text } of source.notes) note(`${path}: ${text}`);
  const { rules, notes } = usableRules(groups);
  for (const text of notes) note(text);
  if (rules.length === 0) return null;
  return new RuleWatch(rules, () => flags.fired("triggered_rules"));
}
