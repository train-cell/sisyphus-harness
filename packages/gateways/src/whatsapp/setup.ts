/**
 * What `setup` says before anything connects (plan §13, H15). It prints the notice and the steps, and stops at pairing: pairing a phone is
 * the owner's act, in a separate process, and this code never does it. It creates no folder and opens no connection.
 */
import { BRAND, type KernelClient } from "@harness/protocol";
import { isOn } from "../core/switch.ts";
import { WHATSAPP_FLAG } from "./loader.ts";
import { say, type Language } from "./words.ts";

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
