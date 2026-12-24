/** Whether the harness changes itself now, who was stopped, and what waits for the person. */
import type { KernelClient, MethodResults, Proposal } from "@harness/protocol";
import { type Look, table } from "../show/look.ts";
import { allChanges, changesText, standingOf } from "./changes.ts";
import type { Language } from "./language.ts";
import { type Words, wordsIn } from "./words.ts";

export interface EvolveStatus {
  readonly switches: MethodResults["guards.killswitch_status"];
  readonly brake: MethodResults["ability.brake"];
  /** Changes on their way, the newest first. */
  readonly open: readonly Proposal[];
}

/** What the kernel says about a file that was never written. */
const NOT_THERE = "missing";
const OPEN = ["staged", "evaluating", "awaiting_approval", "approved", "shadow", "canary"];

export async function statusOf(system: Pick<KernelClient, "call">): Promise<EvolveStatus> {
  const [switches, brake] = await Promise.all([
    system.call("guards.killswitch_status", {}),
    system.call("ability.brake", {}),
  ]);
  const open: Proposal[] = [];
  for await (const one of allChanges(system))
    if (OPEN.includes(one.candidate.status)) open.push(one);
  return { switches, brake, open };
}

export function statusText(
  { switches, brake, open }: EvolveStatus,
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
        [words.engine, isBroken ? words.broken : said(evolution_enabled)],
        [words.growth, isBroken ? words.broken : said(growth_enabled)],
        [words.alone, aloneText(autopromote, words)],
      ],
      look.width,
    ),
    held.length === 0
      ? words.brakeFree
      : [...held.map((line) => look.warn(`! ${line}`)), look.quiet(words.release)].join("\n"),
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
