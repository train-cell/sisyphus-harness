/** Whether the harness changes itself now, who was stopped, and what waits for the person. */

import { randomUUID } from "node:crypto";
import { type AnyChange, isDamaged, standingOf } from "@harness/bff/wire";
import type { EconomyPause, KernelClient, MethodResults } from "@harness/protocol";
import { facts, type Look, wrapped } from "../show/look.ts";
import {
  EVERY_MODEL,
  EVOLVE_FLAGS,
  HOMEOSTASIS,
  isOn,
  type KnownFlag,
  OBSERVE,
  PROPOSE,
  RADAR,
  storedFlags,
  storeFlag,
} from "../work/flags.ts";
import { idOf, shortChange, whatOf } from "./about.ts";
import { allChanges, changesText } from "./changes.ts";
import { pauseText } from "./costs.ts";
import type { Language } from "./language.ts";
import { type SetAside, setAsideFor } from "./trial.ts";
import { type Words, wordsIn } from "./words.ts";

export interface EvolveStatus {
  readonly switches: MethodResults["guards.killswitch_status"];
  /** The features of the engine. Without them nobody looks and nobody proposes, whatever the switches say. */
  readonly features: {
    readonly observe: boolean;
    readonly propose: boolean;
    readonly homeostasis: boolean;
  };
  readonly brake: MethodResults["ability.brake"];
  /** Since when no trial begins by itself, because a month has cost more than it saved. */
  readonly pause: EconomyPause | null;
  /** How all changes together compare with the last good state. */
  readonly drift: Pick<MethodResults["store.last_good"], "due" | "compared">;
  /** Changes on their way, the newest first. */
  readonly open: readonly AnyChange[];
  /** For each of them that waits for its trial, whether somebody can begin it: what is set aside for it. */
  readonly set_aside: Readonly<Record<string, SetAside>>;
  /** Those of them that real conversations try. */
  readonly trials: readonly Trial[];
}

/** No switch ends one that has begun: the kernel only keeps it from new conversations when the harness may not change itself. */
interface Trial {
  readonly change: AnyChange;
  /** Whether new conversations still get it. */
  readonly goes_on: boolean;
  /** How many conversations with it have ended, as far as the kernel has looked. */
  readonly ended: number;
}

/** What the kernel says about a file that was never written. */
const NOT_THERE = "missing";
const OPEN = ["staged", "evaluating", "awaiting_approval", "approved", "shadow", "canary"];

export async function statusOf(system: KernelClient): Promise<EvolveStatus> {
  const [switches, brake, { pause }, { due, compared }, rows] = await Promise.all([
    system.call("guards.killswitch_status", {}),
    system.call("ability.brake", {}),
    system.call("promotion.accounts", { limit: 1 }),
    system.call("store.last_good", {}),
    storedFlags(system),
  ]);
  const features = {
    observe: isOn(OBSERVE, EVERY_MODEL, rows),
    propose: isOn(PROPOSE, EVERY_MODEL, rows),
    homeostasis: isOn(HOMEOSTASIS, EVERY_MODEL, rows),
  };
  const open: AnyChange[] = [];
  for await (const one of allChanges(system)) if (OPEN.includes(standingOf(one))) open.push(one);
  const trials: Trial[] = [];
  for (const change of open) {
    // A damaged one goes no further, and the kernel ends it.
    if (isDamaged(change) || standingOf(change) !== "canary") continue;
    const { way } = await system.call("promotion.rollout", { candidate_id: idOf(change) });
    const isGrowth = change.candidate.mode === "organic_growth";
    const isLetOn = isGrowth ? switches.growth_enabled : switches.evolution_enabled;
    const goes_on = isLetOn && !brake.everybody.holds;
    trials.push({ change, goes_on, ended: way?.look?.new.sessions ?? 0 });
  }
  const set_aside = Object.fromEntries(await setAsideFor(system, open));
  return { switches, features, brake, pause, drift: { due, compared }, open, set_aside, trials };
}

/**
 * For a person it is one switch. Below it are the features of the engine and the kill switch of the kernel, which every step asks again. The
 * kill switch goes off first and on last, so a command that is cut off leaves nothing on that is only half switched.
 */
export async function switchAll(owner: KernelClient, on: boolean): Promise<void> {
  // `evolve.radar` reads pages of other people in the network, so a person turns it on by its own name.
  const flags = EVOLVE_FLAGS.filter(({ flag_id }) => !(on && flag_id === RADAR));
  const wish = { command_id: randomUUID(), evolution_enabled: on, growth_enabled: on };
  if (on) await setFlagsAll(owner, flags, on);
  await owner.call("guards.set_killswitch", wish);
  if (!on) await setFlagsAll(owner, flags, on);
}

/** Stores one value for every model, or for one, for each of these switches that does not have it yet. Shared by `evolve` and `learn`. */
export async function setFlagsAll(
  owner: KernelClient,
  flags: readonly KnownFlag[],
  on: boolean,
  model: string = EVERY_MODEL,
): Promise<void> {
  const rows = await storedFlags(owner);
  for (const flag of flags) {
    const before = rows.find(
      ({ flag_id, model_id }) => flag_id === flag.flag_id && model_id === model,
    );
    if (isOn(flag.flag_id, model, rows) !== on)
      await storeFlag(owner, flag, { kind: "switch", value: on }, model, before);
  }
}

export function statusText(
  { switches, features, brake, pause, drift, open, set_aside, trials }: EvolveStatus,
  language: Language,
  look: Look,
) {
  const words = wordsIn(language);
  const { evolution_enabled, growth_enabled, fault, autopromote } = switches;
  const said = (isOn: boolean) => (isOn ? words.on : words.off);
  // Nobody has said anything about them yet: that is a plain off.
  const isBroken = fault !== null && fault !== NOT_THERE;
  const held = [
    ...(brake.everybody.holds ? [words.brakeHolds(words.everybody, brake.everybody.failed)] : []),
    ...brake.models
      .filter(({ row }) => row.holds)
      .map((one) => words.brakeHolds(`${one.provider_id}/${one.model_id}`, one.row.failed)),
  ];
  const waits = open.filter((one) => standingOf(one) === "awaiting_approval").length;
  const title = waits === 0 ? words.changes : `${words.changes} · ${words.waiting(waits)}`;
  return [
    facts(
      [
        [words.looks, said(features.observe)],
        [words.engine, isBroken ? words.broken : said(features.propose && evolution_enabled)],
        [words.growth, isBroken ? words.broken : said(features.propose && growth_enabled)],
        [words.idle, isBroken ? words.broken : said(features.homeostasis && evolution_enabled)],
        [words.alone, aloneText(autopromote, words)],
      ],
      look.width,
    ),
    held.length === 0
      ? words.brakeFree
      : [
          ...held.map((line) => look.warn(wrapped(`! ${line}`, look.width))),
          look.quiet(wrapped(words.release, look.width)),
        ].join("\n"),
    ...(pause === null ? [] : [pauseText(words, look)]),
    ...(isUnclear(drift) ? [unclearText(words, look)] : []),
    open.length === 0
      ? words.noneOpen
      : [
          look.strong(wrapped(title, look.width)),
          changesText(open, language, look, new Map(Object.entries(set_aside))),
        ].join("\n"),
    ...trials.map((one) => trialText(one, words, look)),
  ].join("\n\n");
}

const trialText = ({ change, goes_on, ended }: Trial, words: Words, look: Look): string =>
  [
    look.warn(wrapped(`! ${words.onTrial(whatOf(change, words))}`, look.width)),
    wrapped(goes_on ? words.someGetIt(ended) : words.nobodyGetsIt, look.width),
    wrapped(words.onlyUndo(shortChange(idOf(change))), look.width),
  ].join("\n");

/** The comparison has given no answer. It is not made a second time, so only the person can say how it goes on. */
export const isUnclear = ({ due, compared }: EvolveStatus["drift"]): boolean =>
  due !== null && compared?.verdict === "undecided";
export const unclearText = (words: Words, look: Look): string =>
  [
    look.warn(wrapped(`! ${words.unclear}`, look.width)),
    wrapped(words.untilThen, look.width),
    look.quiet(wrapped(words.decide, look.width)),
  ].join("\n");

const aloneText = (state: EvolveStatus["switches"]["autopromote"], words: Words): string => {
  if (state.fault !== null && state.fault !== NOT_THERE) return words.broken;
  if (!state.switched_on) return words.off;
  return state.may_promote ? words.on : words.needsSeal;
};
