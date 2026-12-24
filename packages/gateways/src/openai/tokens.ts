/**
 * The tokens of the local API (plan §B, D42). A token is a paired device of the kernel with a name of its own kind: the owner invites it, the
 * kernel makes the token and keeps only its digest, and taking it back counts at once. A phone is a device too, and its token opens nothing
 * here, as a token of a program answers no question.
 */
import { type KernelClient, KernelError } from "@harness/protocol";
import { GatewayError } from "../core/errors.ts";

const KIND = "api:";
const NAME = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._-]{0,39}$/u;

export interface ApiToken {
  readonly device_id: string;
  readonly name: string;
  readonly made_at: string;
}

/** Makes a token for one program. It is in the answer, and nobody can read it again. */
export async function makeToken(
  { owner, system }: { readonly owner: KernelClient; readonly system: KernelClient },
  typed: string,
): Promise<ApiToken & { readonly token: string }> {
  const name = nameIn(typed);
  if ((await listTokens(system)).some((one) => one.name === name))
    throw new GatewayError("ERR_TOKEN_NAME", `there is a token for ${name} already`);
  // Only the owner can invite. Whoever has a connection of a program alone gets no further than here.
  const { invitation } = await owner.call("trust.device_pair", {});
  if (invitation === null)
    throw new GatewayError("ERR_TOKEN", "the kernel has given no invitation");
  const { device, device_token } = await system.call("trust.device_pair", {
    invitation: invitation.code,
    name: `${KIND}${name}`,
  });
  if (device === null || device_token === null)
    throw new GatewayError("ERR_TOKEN", "the kernel has given no token");
  return { device_id: device.device_id, name, made_at: device.paired_at, token: device_token };
}

export async function listTokens(kernel: KernelClient): Promise<readonly ApiToken[]> {
  const { devices } = await kernel.call("trust.device_list", {});
  return devices
    .filter(({ name }) => name.startsWith(KIND))
    .map(({ device_id, name, paired_at }) => ({
      ...{ device_id, name: name.slice(KIND.length), made_at: paired_at },
    }));
}

/** Takes a token back. The next request with it is refused, and no program has to be started again for that. */
export async function dropToken(owner: KernelClient, typed: string): Promise<ApiToken> {
  const name = typed.normalize("NFC");
  const found = (await listTokens(owner)).find(
    (one) => one.name === name || one.device_id === typed,
  );
  if (found === undefined)
    throw new GatewayError("ERR_TOKEN_NAME", `there is no token for ${JSON.stringify(typed)}`);
  await owner.call("trust.device_revoke", { device_id: found.device_id });
  return found;
}

export async function isKnownToken(kernel: KernelClient, token: string): Promise<boolean> {
  try {
    const device = await kernel.call("trust.device_verify", { device_token: token });
    // The mark of the owner would let the holder answer questions. No program gets in with that.
    return device.name.startsWith(KIND) && !device.acts_for_owner;
  } catch (error) {
    if (error instanceof KernelError && error.code === "ERR_NOT_FOUND") return false;
    throw error;
  }
}

function nameIn(typed: string): string {
  const name = typed.normalize("NFC");
  if (!NAME.test(name))
    throw new GatewayError(
      "ERR_TOKEN_NAME",
      "the name of a program has up to 40 letters, digits, spaces, dots and dashes",
    );
  return name;
}
