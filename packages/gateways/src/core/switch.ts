/**
 * The switch of a gateway surface (plan §13 "flags off by default"). A surface is off unless the owner sets it to `true` in its
 * own configuration. Kernel flags are not used here: they are model experiments that need evidence of a proven benefit.
 */
import { GatewayError } from "./errors.ts";

export function switchOf(value: unknown): boolean {
  if (value === undefined || value === false) return false;
  if (value === true) return true;
  throw new GatewayError("ERR_SWITCH", "a switch is true or false; anything else is refused");
}
