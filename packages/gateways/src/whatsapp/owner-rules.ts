/**
 * The owner's own rules for the WhatsApp channel (plan §13, the owner's file): one file, `owner.json`, in the folder of the plugin. It is
 * read again at each start, so a change takes effect at the next start. A missing file is the safe default: no alerts for any other
 * number, and the time zone of this computer. A file that is wrong is refused by its name only, never by its content.
 */
import { isAbsolute, normalize } from "node:path";
import { CronError, Zone } from "@harness/cron";
import { GatewayError } from "../core/errors.ts";
import { canonicalId } from "./identity.ts";
import { OwnerFileError, readOwnerOnly } from "./owner-only.ts";
import { inside } from "./paths.ts";
import type { SubscriptionLimits } from "./subscribe.ts";

const FILE = "owner.json";
/** The most bytes that the owner's file may have: it names a few numbers and zones, never a text. */
const MOST_BYTES = 64 * 1024;
/** The most days that one alert subscription may last, whatever the owner writes. */
const MOST_DAYS = 30;
const MOST_PROJECTS = 50;

export interface OwnerRules {
  /** Null when the owner has set up no destinations: `/subscribe` then says that alerts are not set up. */
  readonly subscriptions: SubscriptionLimits | undefined;
  /** The owner's zone, by its name. */
  readonly timezone: string;
  /** The owner's aliases for `@lid` identifiers: `lid:NUMBER` to the phone number of the person. Empty when none is set. */
  readonly aliases: ReadonlyMap<string, string>;
  /** The owner's number, when the file gives one. The environment is the fallback. */
  readonly owner: string | undefined;
  /** The number of the account, when the file gives one. The paired session is read first, and the environment last. */
  readonly account: string | undefined;
  /** The folders of the projects in which the phone may give work. Empty: the one in which the gateway works. */
  readonly projects: readonly string[];
  /** Whether `/screenshot` may send a picture of this program's own page to the owner's chat. False until the owner says it. */
  readonly allowsScreenshots: boolean;
}

/** The time zone of this computer: the default of the owner's zone, and the only one that the channel reads without the owner's file. */
export const computerZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

const KEYS = new Set([
  "subscriptions",
  "timezone",
  "aliases",
  "owner",
  "account",
  "projects",
  "allow_screenshots",
]);

/** A key that holds one phone number, or none when it is not written. */
function numberKeyOf(key: string, value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const number = numberOf(value);
  if (number === undefined)
    throw refused(`${key} must be a phone number, its digits with the country code`);
  return number;
}

function refused(problem: string): GatewayError {
  return new GatewayError("ERR_OWNER_RULES", `${FILE} is not right: ${problem}`);
}

/** A phone number of the owner's file, in the one spelling that the channel compares: its digits. Undefined for anything that is no number. */
function numberOf(text: unknown): string | undefined {
  if (typeof text !== "string") return undefined;
  const canonical = canonicalId(text);
  return canonical !== undefined && /^\d+$/.test(canonical) ? canonical : undefined;
}

function subscriptionsOf(value: unknown): SubscriptionLimits | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw refused("subscriptions must be an object");
  const { destinations, max_days } = value as Record<string, unknown>;
  if (!Array.isArray(destinations))
    throw refused("subscriptions.destinations must be a list of numbers");
  const numbers = destinations.map((text) => {
    const number = numberOf(text);
    if (number === undefined)
      throw refused(
        "subscriptions.destinations must be a list of numbers, each one a phone number",
      );
    return number;
  });
  if (new Set(numbers).size !== numbers.length)
    throw refused("subscriptions.destinations has a number twice");
  if (!Number.isInteger(max_days) || (max_days as number) < 1 || (max_days as number) > MOST_DAYS)
    throw refused(`subscriptions.max_days must be a whole number from 1 to ${MOST_DAYS}`);
  return { destinations: numbers, max_days: max_days as number };
}

function aliasesOf(value: unknown): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  if (value === undefined) return found;
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw refused("aliases must be an object");
  for (const [lid, number] of Object.entries(value)) {
    const canonical = numberOf(number);
    if (!/^lid:\d+$/.test(lid) || canonical === undefined)
      throw refused("aliases must map lid:NUMBER to a phone number");
    found.set(lid, canonical);
  }
  // A person has one `@lid`. A second one for the same number is a slip of the pen that gives somebody else the rights of that person.
  if (new Set(found.values()).size !== found.size)
    throw refused("aliases gives one phone number to two people");
  return found;
}

function projectsOf(value: unknown): readonly string[] {
  if (value === undefined) return [];
  const isFolder = (one: unknown): one is string =>
    typeof one === "string" && isAbsolute(one) && normalize(one) === one && !/\p{Cc}/u.test(one);
  if (!Array.isArray(value) || value.length > MOST_PROJECTS || !value.every(isFolder))
    throw refused(
      `projects must be a list of at most ${MOST_PROJECTS} folders, each one whole from /`,
    );
  if (new Set(value).size !== value.length) throw refused("projects has a folder twice");
  return value;
}

/** The text of the owner's file, or `{}` when there is none. A file that is not safe to read is refused, and the refusal names the file. */
function textOf(path: string): string {
  try {
    return readOwnerOnly(path, MOST_BYTES) ?? "{}";
  } catch (error) {
    if (error instanceof OwnerFileError) throw new GatewayError("ERR_OWNER_RULES", error.message);
    throw error;
  }
}

/** The owner's rules as the file says them now. Nothing here is cached: the next start reads the file again. */
export const ownerRulesOf = (appHome: string): OwnerRules => rulesIn(objectOf(appHome));

/**
 * The owner's file as it is to be written with these lines. Every other line of it stays, and one that is `undefined` goes. A file that is not
 * right, before or after, is refused.
 */
export function ownerFileWith(
  appHome: string,
  lines: {
    readonly projects?: readonly string[] | undefined;
    readonly allow_screenshots?: true | undefined;
  },
): { readonly file: string; readonly text: string } {
  const next = { ...objectOf(appHome), ...lines };
  rulesIn(JSON.parse(JSON.stringify(next)) as Record<string, unknown>);
  return { file: inside(appHome, FILE), text: `${JSON.stringify(next, null, 2)}\n` };
}

function objectOf(appHome: string): Record<string, unknown> {
  const written = textOf(inside(appHome, FILE));
  let parsed: unknown;
  try {
    parsed = JSON.parse(written);
  } catch {
    throw refused("it is not JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw refused("it must be one object");
  return parsed as Record<string, unknown>;
}

function rulesIn(parsed: Record<string, unknown>): OwnerRules {
  const unknown = Object.keys(parsed).find((key) => !KEYS.has(key));
  if (unknown !== undefined) throw refused(`the key ${unknown} is not one that the owner can set`);
  const { subscriptions, timezone, aliases, owner, account, projects } = parsed;
  const { allow_screenshots = false } = parsed;
  if (typeof allow_screenshots !== "boolean")
    throw refused("allow_screenshots must be true or false");
  const zone = timezone ?? computerZone();
  if (typeof zone !== "string") throw refused("timezone must be a name such as Europe/Athens");
  try {
    new Zone(zone);
  } catch (error) {
    if (error instanceof CronError) throw refused("timezone is not a time zone name");
    throw error;
  }
  return {
    owner: numberKeyOf("owner", owner),
    account: numberKeyOf("account", account),
    subscriptions: subscriptionsOf(subscriptions),
    timezone: zone,
    aliases: aliasesOf(aliases),
    projects: projectsOf(projects),
    allowsScreenshots: allow_screenshots,
  };
}
