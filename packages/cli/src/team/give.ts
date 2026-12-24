/** `--give PART=NAME`: the person gives a part of a task to a program of somebody else (plan §8.6). Nobody else can, and no model. */
import {
  EXTERNAL_WORKERS,
  type ExternalName,
  isExternal,
  type NewCard,
} from "@harness/orchestrator";
import type { Given } from "../arguments.ts";
import { UsageError } from "../errors.ts";

export const GIVE_OPTIONS = { give: { type: "string", multiple: true } } as const;

export const GIVE_HELP = `  --give PART=NAME    gives a part to a program of somebody else that you have switched on: ${EXTERNAL_WORKERS.join(" or ")}. The parts of
                      --part are called part-1, part-2 and so on. See external --help`;

export function givenOut(
  parts: readonly NewCard[] | null,
  { options }: Pick<Given, "options">,
): readonly NewCard[] | null {
  const wishes = Array.isArray(options.give) ? options.give : [];
  if (wishes.length === 0) return parts;
  if (parts === null)
    throw new UsageError('--give says who does a part, so it needs parts: --part "PATH: WHAT"');
  const by = new Map<string, ExternalName>();
  for (const wish of wishes) {
    const [, id = "", name = ""] = /^\s*([^=\s]+)\s*=\s*(\S+)\s*$/.exec(wish) ?? [];
    if (!isExternal(name))
      throw new UsageError(
        `--give takes PART=NAME, for example part-1=${EXTERNAL_WORKERS[0]}, and not "${wish}". The names are ${EXTERNAL_WORKERS.join(" and ")}`,
      );
    if (!parts.some((part) => part.id === id))
      throw new UsageError(
        `there is no "${id}". The parts are ${parts.map((part) => part.id).join(", ")}`,
      );
    if (by.has(id)) throw new UsageError(`${id} is given to two workers`);
    by.set(id, name);
  }
  return parts.map((part) => {
    const name = by.get(part.id);
    return name === undefined ? part : { ...part, by: name };
  });
}
