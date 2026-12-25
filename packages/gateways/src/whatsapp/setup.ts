/**
 * What `setup` says before anything connects (plan §13, H15). It prints the notice and the steps, and stops at pairing: pairing a phone is
 * the owner's act, in a separate process, and this code never does it. It creates no folder and opens no connection.
 */
import { BRAND, type KernelClient } from "@harness/protocol";
import { isOn } from "../core/switch.ts";
import { WHATSAPP_FLAG } from "./loader.ts";
import { type Language, say } from "./words.ts";

/** What the setup command knows about the owner and the channel, before it asks anything. */
export interface PairingAsk {
  /** Is a person at the terminal (both ends are one)? */
  readonly person: boolean;
  /** Is the command asked for JSON? Then nothing is paired. */
  readonly json: boolean;
  readonly switchOn: boolean;
  /** Is the library installed in its place (found, not loaded)? */
  readonly libraryThere: boolean;
  /** The command that puts the library in its place, by hand, for the sentence that says so. Nothing runs it. */
  readonly libraryCommand: string;
  /** Is there a session already? */
  readonly sessionThere: boolean;
  /** The command that turns the switch on, for the sentence that says so. */
  readonly switchCommand: string;
}

export type PairingNext =
  { readonly kind: "pair" } | { readonly kind: "sentence"; readonly text: string };

/**
 * Whether the setup command may start the pairing: only at a terminal, after a yes of the person, with the switch on, the library installed,
 * and no session yet. Otherwise a sentence with the next step, and nothing is started.
 */
export function pairingNextOf(ask: PairingAsk, language: Language): PairingNext {
  if (ask.json || !ask.person) return { kind: "sentence", text: say("pair_terminal", language) };
  if (!ask.switchOn)
    return {
      kind: "sentence",
      text: say("setup_switch_off", language, { command: ask.switchCommand }),
    };
  if (!ask.libraryThere)
    return {
      kind: "sentence",
      text: say("pair_library_missing", language, { command: ask.libraryCommand }),
    };
  if (ask.sessionThere) return { kind: "sentence", text: say("pair_session_there", language) };
  return { kind: "pair" };
}

export type StepState = "done" | "owner" | "pending-live" | "stopped";

export interface SetupStep {
  readonly state: StepState;
  readonly text: string;
}

export interface SetupPlan {
  readonly notice: string;
  readonly steps: readonly SetupStep[];
  /** The step at which this program stops. Pairing is never done here. */
  readonly stoppedAt: "pairing";
}

/** The plan for the owner, with the state of the switch as the kernel has it now. */
export async function setupPlan(kernel: KernelClient, language: Language): Promise<SetupPlan> {
  const on = await isOn(kernel, WHATSAPP_FLAG);
  const command = `${BRAND.command} flags set ${WHATSAPP_FLAG.flag_id} on`;
  const steps: SetupStep[] = [
    on
      ? { state: "done", text: say("setup_switch_on", language) }
      : { state: "owner", text: say("setup_switch_off", language, { command }) },
    { state: "pending-live", text: say("setup_package", language) },
    { state: "stopped", text: say("setup_pairing", language) },
  ];
  return { notice: say("notice", language), steps, stoppedAt: "pairing" };
}
