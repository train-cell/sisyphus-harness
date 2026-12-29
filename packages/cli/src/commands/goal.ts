/** `goal`: a sentence that stands beside every task of a conversation, until the person says that it is over (plan §7.6). */
import type { KernelClient } from "@harness/protocol";
import { textOf } from "../arguments.ts";
import type { Command } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import type { Language } from "../history/language.ts";
import { idIn } from "../names.ts";
import { hung, type Look, localTime } from "../show/look.ts";
import { sessionNamed } from "../show/talk.ts";
import { type Aim, aimOf, dropAim, lastSaid, readAim, writeAim } from "../work/aim.ts";

const WORDS = {
  en: {
    none: "this conversation has no goal. /goal WORDS gives it one, or run --goal WORDS",
    set: "The goal of this conversation, from the next task on",
    done: "The goal is reached, and the next task has none",
    dropped: "The goal is let go, and the next task has none",
    goal: "Goal",
    since: (when: string) => `since ${when}`,
    said: "How far it is, says the model",
    unsaid: "The model has said nothing about it yet",
  },
  el: {
    none: "αυτή η συζήτηση δεν έχει στόχο. Με /goal ΛΟΓΙΑ παίρνει έναν, ή με run --goal ΛΟΓΙΑ",
    set: "Ο στόχος αυτής της συζήτησης, από την επόμενη εργασία",
    done: "Ο στόχος επιτεύχθηκε, και η επόμενη εργασία δεν έχει στόχο",
    dropped: "Ο στόχος αφέθηκε, και η επόμενη εργασία δεν έχει στόχο",
    goal: "Στόχος",
    since: (when: string) => `από ${when}`,
    said: "Πόσο κοντά είναι, λέει το μοντέλο",
    unsaid: "Το μοντέλο δεν έχει πει τίποτα γι' αυτόν ακόμα",
  },
} as const satisfies Record<Language, unknown>;

export interface GoalAsk {
  readonly text: string | null;
  readonly end: "done" | "dropped" | null;
}

/** What somebody wants with the goal: to see it, to say it, or to end it. */
export function goalAsk(places: readonly string[], options: Record<string, unknown>): GoalAsk {
  const text = places.join(" ").trim();
  const isDone = options.done === true;
  const isDropped = options.drop === true;
  if (isDone && isDropped) throw new UsageError("--done and --drop are two answers. Give one");
  if ((isDone || isDropped) && text !== "")
    throw new UsageError("a new goal takes the place of the old one: leave --done and --drop out");
  return {
    text: text === "" ? null : aimOf(text),
    end: isDone ? "done" : isDropped ? "dropped" : null,
  };
}

export interface GoalSaid {
  readonly session_id: string;
  readonly goal: Aim | null;
  /** The last line of the model about it. */
  readonly said: string | null;
  readonly did: "shown" | "set" | "done" | "dropped";
}

/** Does it for one conversation. The command and the screen do the same. */
export async function doGoal(
  { appHome, system }: { readonly appHome: string; readonly system: Pick<KernelClient, "call"> },
  session_id: string,
  { text, end }: GoalAsk,
): Promise<GoalSaid> {
  if (text !== null) {
    await writeAim(appHome, session_id, text);
    return { session_id, goal: await readAim(appHome, session_id), said: null, did: "set" };
  }
  // A file that nobody can read can still be taken away.
  if (end === "dropped") {
    await dropAim(appHome, session_id);
    return { session_id, goal: null, said: null, did: end };
  }
  const goal = await readAim(appHome, session_id);
  const said = goal === null ? null : await lastSaid(system, session_id);
  if (end === null) return { session_id, goal, said, did: "shown" };
  if (goal === null) throw new UsageError("this conversation has no goal that could be reached");
  await dropAim(appHome, session_id);
  return { session_id, goal: null, said, did: end };
}

export function goalText({ goal, said, did }: GoalSaid, look: Look): string {
  const words = WORDS[look.language ?? "en"];
  if (did === "done" || did === "dropped") return words[did];
  if (goal === null) return hung(words.none, look.width);
  if (did === "set") return hung(`${words.set}: ${goal.text}`, look.width);
  return [
    hung(`${look.strong(words.goal)}: ${goal.text}`, look.width),
    look.quiet(`  ${words.since(localTime(goal.since))}`),
    hung(said === null ? words.unsaid : `${words.said}: ${said}`, look.width),
  ].join("\n");
}

export const goal: Command = {
  name: "goal",
  places: ["WORDS..."],
  options: {
    done: { type: "boolean" },
    drop: { type: "boolean" },
    session: { type: "string" },
  },
  summary: "a goal that stands beside every task of a conversation, until you say that it is over",
  help: `WORDS are the goal, in your own words. They go along with every task of the conversation, and the model ends each one with a line that says
how far the goal is. Without WORDS you see the goal and the last such line. It changes no right, no limit and no rule, and nothing
begins by itself because of it.

  --done          you say that it is reached
  --drop          you let it go
  --session ID    the conversation, by the beginning of its ID or by its name. Without it the last one

A new conversation gets its goal with run --goal WORDS.`,
  async run(invocation) {
    const { given, kernel, output, look } = invocation;
    const ask = goalAsk(given.places, given.options);
    if (!kernel.hasHome) throw new UsageError("there is no conversation yet");
    const system = await kernel.system();
    const typed = await idIn(kernel.appHome, textOf(given, "session") ?? "last");
    const session_id = await sessionNamed(system, typed);
    const said = await doGoal({ appHome: kernel.appHome, system }, session_id, ask);
    output.result(said, () => goalText(said, look));
    return EXIT.success;
  },
};
