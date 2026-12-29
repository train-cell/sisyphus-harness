/**
 * `devices`, `devices allow`, `devices disallow` and `devices remove`: the phones that are paired with this computer, and whether one may
 * answer questions for you (plan Appendix C "Session policy"). A phone is paired at the page, which gives the words for it. What is said
 * here counts at once, also for a phone that has the page open now.
 */
import { BRAND } from "@harness/protocol";
import type { Command, Invocation } from "../command.ts";
import { NotAvailable, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { withPlugin } from "../gateway/plugin.ts";
import { localTime, table } from "../show/look.ts";

/** The programs of the local API are devices of the kernel too. They have commands of their own (`gateway tokens`). */
const PROGRAM = "api:";

export const devices: Command = {
  name: "devices",
  places: [],
  options: {},
  summary: "which phones are paired with this computer, and whether one may answer for you",
  help: `Pair one at the page: ${BRAND.command} web --home-lan ADDR --cert FILE --key FILE
Let it answer questions for you: ${BRAND.command} devices allow ID. Withdraw it: ${BRAND.command} devices remove ID`,
  async run({ output, kernel, look }) {
    const known = kernel.hasHome ? await phonesOf(kernel) : [];
    const alone = known.length === 0 ? null : await withoutPhone(kernel.appHome);
    const paired = known.map((one) => ({ ...one, waits_for_phone: one.device_id === alone }));
    output.result({ devices: paired }, () =>
      paired.length === 0
        ? "no phone is paired"
        : table(
            paired.map(({ device_id, name, paired_at, acts_for_owner, waits_for_phone }) => [
              device_id,
              name,
              `since ${localTime(paired_at)}`,
              !acts_for_owner
                ? "only reads"
                : waits_for_phone
                  ? "allowed, but no phone is paired with WhatsApp yet"
                  : "may answer for you",
            ]),
            look.width,
          ),
    );
    return EXIT.success;
  },
};

export const devicesAllow: Command = {
  name: "devices allow",
  places: ["ID"],
  options: {},
  summary: "let a paired phone answer questions for you",
  help: "It answers those that are asked from now on. A program of somebody else is allowed at a terminal alone, never by a phone. To a change of the harness it can say no at the page, and you say yes at this computer.",
  run: (invocation) => mark(invocation, true),
};

export const devicesDisallow: Command = {
  name: "devices disallow",
  places: ["ID"],
  options: {},
  summary: "a paired phone only reads from now on",
  help: "A yes that it gave and that no run has used yet is worth nothing any more.",
  run: (invocation) => mark(invocation, false),
};

export const devicesRemove: Command = {
  name: "devices remove",
  places: ["ID"],
  options: {},
  summary: "withdraw a paired phone",
  help: "It is out at once, at every page. To come back it needs new words from you.",
  async run(invocation) {
    const { output, kernel, look } = invocation;
    const { device_id, name } = await phoneOf(invocation);
    await (await kernel.owner()).call("trust.device_revoke", { device_id });
    output.result({ device_id, name, is_removed: true }, () => look.good(`✓ ${name} is out`));
    return EXIT.success;
  },
};

async function mark(invocation: Invocation, acts_for_owner: boolean): Promise<ExitCode> {
  const { output, kernel, look } = invocation;
  const { device_id, name } = await phoneOf(invocation);
  await (await kernel.owner()).call("trust.device_pair", { device_id, acts_for_owner });
  output.result({ device_id, name, acts_for_owner }, () =>
    look.good(acts_for_owner ? `✓ ${name} may answer for you` : `✓ ${name} only reads now`),
  );
  return EXIT.success;
}

const phonesOf = async (kernel: Invocation["kernel"]) =>
  (await (await kernel.owner()).call("trust.device_list", {})).devices.filter(
    ({ name }) => !name.startsWith(PROGRAM),
  );

/** The device of the WhatsApp channel, while nobody can answer there. Without the plugin of the channel there is none. */
async function withoutPhone(appHome: string): Promise<string | null> {
  try {
    return await withPlugin(async () =>
      (await import("../gateway/whatsapp-facts.ts")).deviceWithoutPhone(appHome),
    );
  } catch (error) {
    if (error instanceof NotAvailable) return null;
    throw error;
  }
}

async function phoneOf({ given, kernel }: Invocation) {
  const wanted = given.places[0] ?? "";
  const found = (await phonesOf(kernel)).find(({ device_id }) => device_id === wanted);
  if (found === undefined)
    throw new UsageError(`no paired phone has the ID "${wanted}". See: ${BRAND.command} devices`);
  return found;
}
