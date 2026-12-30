/**
 * How the WhatsApp channel stands, for the command and for the page. It looks at the switch, at the folder of the plugin and at the kernel's
 * lists, and opens no connection. No phone number leaves this file: only whether the two are given.
 */
import { join } from "node:path";
import type { WhatsAppStatus } from "@harness/bff/wire";
import { isOn, targetOf, waitingRows } from "@harness/gateways";
import {
  actingDevice,
  connectionKeptAt,
  hasSessionAt,
  installCommandOf,
  libraryEntryOf,
  ownerRulesOf,
  packageVersionAt,
  pairedNumberAt,
  pairedSessionAt,
  pairingNextOf,
  pluginFolder,
  storedId,
  WHATSAPP_FLAG,
} from "@harness/gateways/whatsapp";
import { BRAND, type KernelClient } from "@harness/protocol";

type Env = Readonly<Record<string, string | undefined>>;

/** The library in its one place. Only the place is looked at: nothing is loaded. */
export interface LibraryPlace {
  /** The file that it is loaded from, or null when nothing is installed. */
  readonly entry: string | null;
  /** Why the place cannot be used, or null. */
  readonly problem: string | null;
}

export function libraryPlaceOf(appHome: string): LibraryPlace {
  try {
    return { entry: libraryEntryOf(appHome), problem: null };
  } catch (error) {
    return { entry: null, problem: messageOf(error, "the place cannot be read") };
  }
}

export interface WhatsAppFacts extends Omit<WhatsAppStatus, "pairing" | "device_without_phone"> {
  readonly library_problem: string | null;
}

/** The numbers come from the owner's file, the paired session and the environment: the same sources as the channel reads. */
export async function whatsAppFactsOf(
  system: KernelClient,
  appHome: string,
  env: Env,
): Promise<WhatsAppFacts> {
  const on = await isOn(system, WHATSAPP_FLAG);
  const folder = pluginFolder(appHome);
  const session = join(folder, "session");
  const { rules, problem: numbers_problem } = rulesOf(appHome);
  const isGiven = (name: string) => (env[name] ?? "") !== "";
  const hasOwner = rules?.owner !== undefined || isGiven("APP_WHATSAPP_OWNER");
  const hasAccount =
    pairedNumberAt(session) !== null ||
    rules?.account !== undefined ||
    isGiven("APP_WHATSAPP_ACCOUNT");
  // The library is looked for only while the channel is on: with the channel off, "not installed" would state a fact nobody has checked.
  const place = on ? libraryPlaceOf(appHome) : null;
  return {
    on,
    numbers: hasOwner && hasAccount,
    numbers_problem,
    library:
      place === null
        ? "not_checked"
        : place.problem !== null
          ? "not_safe"
          : place.entry !== null
            ? "installed"
            : "not_installed",
    library_problem: place?.problem ?? null,
    library_version: place?.entry ? packageVersionAt(place.entry) : null,
    library_command: installCommandOf(appHome),
    paired: pairedSessionAt(session),
    connected: on && connectionKeptAt(join(folder, "connection.json")),
    answers_for_owner: (await actingDevice(system, appHome)) !== null,
    waiting: (await waitingRows(system, targetOf("whatsapp"))).length,
  };
}

function rulesOf(appHome: string) {
  try {
    return { rules: ownerRulesOf(appHome), problem: null };
  } catch (error) {
    return { rules: undefined, problem: messageOf(error, "the file cannot be read") };
  }
}

const messageOf = (error: unknown, otherwise: string): string =>
  error instanceof Error ? error.message : otherwise;

/** The device of this channel that is allowed while no phone is paired, so that nobody can answer there yet. Null: a phone is paired, or nothing is allowed. */
export const deviceWithoutPhone = (appHome: string): string | null =>
  pairedSessionAt(join(pluginFolder(appHome), "session")) ? null : storedId(appHome);

/** Why the page cannot begin a pairing now, with the next step in both languages, or null: the same rules as at the terminal. */
export async function mayPairOnPage(system: KernelClient, appHome: string): Promise<string | null> {
  const { entry, problem } = libraryPlaceOf(appHome);
  if (problem !== null) return problem;
  const next = pairingNextOf(
    {
      person: true,
      json: false,
      switchOn: await isOn(system, WHATSAPP_FLAG),
      libraryThere: entry !== null,
      libraryCommand: installCommandOf(appHome),
      sessionThere: hasSessionAt(join(pluginFolder(appHome), "session")),
      switchCommand: `${BRAND.command} flags set ${WHATSAPP_FLAG.flag_id} on`,
    },
    "both",
  );
  return next.kind === "pair" ? null : next.text;
}
