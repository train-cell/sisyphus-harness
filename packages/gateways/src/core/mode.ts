/**
 * The gateway mode (plan §13: `APP_GATEWAY_MODE=mock` is mandatory in tests). Only the mock mode exists in this build. A real channel
 * needs its own session and the owner's approval, so every other value is refused rather than guessed at.
 */
import { GatewayError } from "./errors.ts";

export type GatewayMode = "mock";

export function gatewayModeOf(env: Readonly<Record<string, string | undefined>>): GatewayMode {
  const value = env.APP_GATEWAY_MODE;
  if (value === undefined || value === "" || value === "mock") return "mock";
  throw new GatewayError(
    "ERR_GATEWAY_MODE",
    `gateway mode ${value} is not available in this build`,
  );
}
