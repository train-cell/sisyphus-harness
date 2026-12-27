/**
 * Computer use is a gate that says no. A run never gets it, and nothing a run does can switch it on: there is no setting here that
 * a run reaches, and the answer takes no argument. A person switches it on in the settings, outside of any run.
 */

export const COMPUTER_USE_REFUSAL =
  "computer use is refused for a run: a person switches it on in the settings, never a run";

export interface ComputerUseAnswer {
  readonly allowed: false;
  readonly reason: string;
}

export function computerUse(): ComputerUseAnswer {
  return { allowed: false, reason: COMPUTER_USE_REFUSAL };
}
