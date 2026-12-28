/** The word of the person about how much a model works on each answer (`--effort`, `/effort`). */
import { BRAND } from "@harness/protocol";
import { EFFORT_LEVELS, type Effort, effortFor, isEffort } from "@harness/runtime";
import { type Given, textOf } from "../arguments.ts";
import { UsageError } from "../errors.ts";
import type { ChosenModel } from "./provider.ts";

export function effortIn(given: Given): Effort | undefined {
  const typed = textOf(given, "effort");
  if (typed === undefined) return undefined;
  if (isEffort(typed)) return typed;
  throw new UsageError(`--effort is ${EFFORT_LEVELS.join(", ")}, not "${typed}"`);
}

/**
 * What to say before a model works with this effort: nothing when it takes exactly that. Of one that takes none, as far as anybody knows, the
 * wish would change nothing without a word, so it is refused.
 */
export function effortNote(
  { name, provider, info }: Pick<ChosenModel, "name" | "provider" | "info">,
  wanted: Effort,
): string | null {
  const taken = effortFor(info.efforts, wanted);
  if (taken === undefined)
    throw new UsageError(
      `nobody has said that ${name} takes an effort. When its provider says so, write which levels: ${BRAND.command} models add ${provider.id} ${info.id} --efforts low,medium,high`,
    );
  if (taken === wanted) return null;
  return `${name} takes ${info.efforts?.join(", ")}, so it works with ${taken}`;
}

/** The levels of a model and which one counts now. Null: nobody has said that it takes any. */
export function effortWords(
  { name, info }: Pick<ChosenModel, "name" | "info">,
  said: Effort | undefined,
): string | null {
  if (info.efforts === undefined) return null;
  const now = said === undefined ? "its profile decides by the kind of task" : `now ${said}`;
  return `${name} takes ${info.efforts.join(", ")}: ${now}`;
}
