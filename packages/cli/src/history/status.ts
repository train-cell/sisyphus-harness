/** Whether the harness changes itself now, who was stopped, and what waits for the person. */
import { randomUUID } from "node:crypto";
import type { EconomyPause, KernelClient, MethodResults, Proposal } from "@harness/protocol";
import { type Look, table } from "../show/look.ts";
import {
  EVERY_MODEL,
  EVOLVE_FLAGS,
  isOn,
  OBSERVE,
  PROPOSE,
  storedFlags,
  storeFlag,
} from "../work/flags.ts";
import { allChanges, changesText, standingOf } from "./changes.ts";
import { pauseText } from "./costs.ts";
import type { Language } from "./language.ts";
import { type Words, wordsIn } from "./words.ts";

export interface EvolveStatus {
  readonly switches: MethodResults["guards.killswitch_status"];
  /** The features of the engine. Without them nobody looks and nobody proposes, whatever the switches say. */
  readonly features: { readonly observe: boolean; readonly propose: boolean };
  readonly brake: MethodResults["ability.brake"];
  /** Since when no trial begins by itself, because a month has cost more than it saved. */
  readonly pause: EconomyPause | null;
  /** Changes on their way, the newest first. */
  readonly open: readonly Proposal[];
}

/** What the kernel says about a file that was never written. */
const NOT_THERE = "missing";
const OPEN = ["staged", "evaluating", "awaiting_approval", "approved", "shadow", "canary"];

export async function statusOf(system: KernelClient): Promise<EvolveStatus> {
  const [switches, brake, { pause }, rows] = await Promise.all([
    system.call("guards.killswitch_status", {}),
    system.call("ability.brake", {}),
    system.call("promotion.accounts", { limit: 1 }),
    storedFlags(system),
  ]);
  const features = {
    observe: isOn(OBSERVE, EVERY_MODEL, rows),
    propose: isOn(PROPOSE, EVERY_MODEL, rows),
  };
  const open: Proposal[] = [];
  for await (const one of allChanges(system))
    if (OPEN.includes(one.candidate.status)) open.push(one);
  return { switches, features, brake, pause, open };
}

/**
 * For a person it is one switch. Below it are the features of the engine and the kill switch of the kernel, which every step asks again. The
 * kill switch goes off first and on last, so a command that is cut off leaves nothing on that is only half switched.
 */
export async function switchAll(owner: KernelClient, on: boolean): Promise<void> {
  const flags = async () => {
    const rows = await storedFlags(owner);
    for (const flag of EVOLVE_FLAGS) {
      const before = rows.find(
        ({ flag_id, model_id }) => flag_id === flag.flag_id && model_id === EVERY_MODEL,
      );
      if (isOn(flag.flag_id, EVERY_MODEL, rows) !== on)
        await storeFlag(owner, flag, { kind: "switch", value: on }, EVERY_MODEL, before);
    }
  };
  const wish = { command_id: randomUUID(), evolution_enabled: on, growth_enabled: on };
  if (on) await flags();
  await owner.call("guards.set_killswitch", wish);
  if (!on) await flags();
}

export function statusText(
  { switches, features, brake, pause, open }: EvolveStatus,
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
  return [
    table(
      [
        [words.looks, said(features.observe)],
        [words.engine, isBroken ? words.broken : said(features.propose && evolution_enabled)],
        [words.growth, isBroken ? words.broken : said(features.propose && growth_enabled)],
        [words.alone, aloneText(autopromote, words)],
      ],
      look.width,
    ),
    held.length === 0
      ? words.brakeFree
      : [...held.map((line) => look.warn(`! ${line}`)), look.quiet(words.release)].join("\n"),
    ...(pause === null ? [] : [pauseText(words, look)]),
    open.length === 0
      ? words.noneOpen
      : [
          look.strong(waits === 0 ? words.changes : `${words.changes} · ${words.waiting(waits)}`),
          changesText(open, language, look),
        ].join("\n"),
  ].join("\n\n");
}

const aloneText = (state: EvolveStatus["switches"]["autopromote"], words: Words): string => {
  if (state.fault !== null && state.fault !== NOT_THERE) return words.broken;
  if (!state.switched_on) return words.off;
  return state.may_promote ? words.on : words.needsSeal;
};
