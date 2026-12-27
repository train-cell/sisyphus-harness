import { GatewayError } from "./errors.ts";

/**
 * `mock`: the played transport on this computer, the only one that tests and demos use. `library`: the channel's library, which the owner
 * connects with a session that is paired on this computer.
 */
export type GatewayMode = "mock" | "library";

/**
 * The mode of the gateway. `APP_GATEWAY_MODE=mock` is the played transport and `library` the real one. Without the variable, the library is
 * used when there is a paired session, and the played transport otherwise. Any other value is refused by its name.
 */
export function gatewayModeOf(
  env: Readonly<Record<string, string | undefined>>,
  sessionThere = false,
): GatewayMode {
  const value = env.APP_GATEWAY_MODE;
  if (value === "mock") return "mock";
  if (value === "library") return "library";
  if (value === undefined || value === "") return sessionThere ? "library" : "mock";
  throw new GatewayError(
    "ERR_GATEWAY_MODE",
    `gateway mode ${value} is not available in this build; use mock or library`,
  );
}
