/**
 * A conversation goes on with the model that it began with (plan §8.1: "The model in use is never swapped silently"). When the server has
 * another version under the same name, the person decides, and without a person nothing goes on.
 */
import { BRAND } from "@harness/protocol";
import { stampOf, swapNotice } from "@harness/router";
import { Person } from "../ask.ts";
import type { Invocation } from "../command.ts";
import { PersonNeeded } from "../errors.ts";
import { hasPerson } from "../io.ts";
import { whyAway } from "../models/ask-port.ts";
import { isLoopback } from "../models/settings.ts";
import type { KnownModel } from "./provider.ts";
import type { Setup } from "./story.ts";

/** True: it is another one, and the person goes on with it. */
export async function sameModel(
  { io, output, look }: Pick<Invocation, "io" | "output" | "look">,
  before: Setup | null,
  model: KnownModel,
): Promise<boolean> {
  const what = before === null ? null : whatChanged(before, model);
  if (what === null) return false;
  const { provider, info } = model;
  // A server that says nothing has not said that it has another one. Whoever chooses the model finds out that it is away.
  const isHere = isLoopback(new URL(provider.base_url));
  if (isHere && (await whyAway(provider.base_url, info.id, io.interrupted)) !== null) return false;
  const how = waysOn(model);
  if (!hasPerson(io)) throw new PersonNeeded(`${what}. Nothing was begun. ${how}`);
  output.note(look.warn(what));
  const person = new Person(io);
  try {
    if ((await person.yesToThis("Go on with it?", io.interrupted)) === true) return true;
  } finally {
    person.close();
  }
  throw new PersonNeeded(`the conversation waits, and nothing was begun. ${how}`);
}

export const waysOn = ({ name }: Pick<KnownModel, "name">): string =>
  `Go on with it: --model ${name}. Or choose another one: ${BRAND.command} models`;

/** Null: it is the model of before, or another one, which nobody can mistake for it. */
export function whatChanged(before: Setup, model: KnownModel): string | null {
  const { name, isLocal, facts, provider } = model;
  if (before.model !== name) return null;
  if (before.is_local && !isLocal)
    return `${name} worked on this computer, and now it sends the words to ${facts.sent_to ?? new URL(provider.base_url).host}`;
  const now = stampOf(facts);
  // An older record does not say which version it was. Then nobody can say that it has changed.
  const version = before.model_version ?? now.version;
  return swapNotice({ ...now, version }, now)?.text ?? null;
}
