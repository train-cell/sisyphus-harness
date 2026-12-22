/** Protocol version and negotiation (plan H1): another major is refused, the lower minor is used. */
import { ContractError } from "./errors.ts";

export interface ProtocolVersion {
  readonly major: number;
  readonly minor: number;
}

/** Must equal the `x-version` of schemas/rpc.schema.json (major and minor). A test checks it. */
export const PROTOCOL_VERSION: ProtocolVersion = { major: 1, minor: 0 };

/** Both sides speak the lower minor of one major. Other majors are refused before any write. */
export function negotiate(client: ProtocolVersion, server: ProtocolVersion): ProtocolVersion {
  if (client.major !== server.major) {
    throw new ContractError(
      "ERR_PROTOCOL_VERSION",
      "",
      `client major ${client.major} does not match server major ${server.major}`,
    );
  }
  return { major: server.major, minor: Math.min(client.minor, server.minor) };
}
