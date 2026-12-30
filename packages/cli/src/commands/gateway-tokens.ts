/** `gateway token`, `gateway tokens` and `gateway revoke`: which programs on this computer may give work over the local API (plan §B). */
import { dropToken, listTokens, makeToken } from "@harness/gateways";
import { BRAND } from "@harness/protocol";
import type { Command } from "../command.ts";
import { EXIT } from "../exit.ts";
import { localTime, table } from "../show/look.ts";
import { ASKED_FOR } from "./key.ts";

export const gatewayToken: Command = {
  name: "gateway token",
  places: ["NAME"],
  options: {},
  aboutKeys: ASKED_FOR,
  summary: "make a token for one program that may use the local API",
  help: `NAME says for you which program it is. The token is shown once: the kernel keeps only its fingerprint.
Take it back at any time: ${BRAND.command} gateway revoke NAME`,
  async run({ given, output, kernel, look }) {
    const made = await makeToken(await kernel.owner(), given.places[0] ?? "");
    output.result(made, () => made.token);
    output.note(look.quiet(`· this is the token of ${made.name}. It is not shown again`));
    return EXIT.success;
  },
};

export const gatewayTokens: Command = {
  name: "gateway tokens",
  places: [],
  options: {},
  summary: "which programs have a token for the local API",
  help: `A token itself cannot be shown. Take one back: ${BRAND.command} gateway revoke NAME`,
  async run({ output, kernel, look }) {
    const tokens = kernel.hasHome ? await listTokens(await kernel.system()) : [];
    output.result({ tokens }, () =>
      tokens.length === 0
        ? `no program has a token. Make one: ${BRAND.command} gateway token NAME`
        : table(
            tokens.map(({ name, made_at }) => [name, `since ${localTime(made_at)}`]),
            look.width,
          ),
    );
    return EXIT.success;
  },
};

export const gatewayRevoke: Command = {
  name: "gateway revoke",
  places: ["NAME"],
  options: {},
  aboutKeys: ASKED_FOR,
  summary: "take the token of a program back",
  help: "It counts from the next request on, also while the gateway is running.",
  async run({ given, output, kernel, look }) {
    const { name, device_id } = await dropToken(await kernel.owner(), given.places[0] ?? "");
    output.result({ name, device_id, is_revoked: true }, () =>
      look.good(`✓ the token of ${name} opens nothing any more`),
    );
    return EXIT.success;
  },
};
