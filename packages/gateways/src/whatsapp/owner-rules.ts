/**
 * The owner's own rules for the WhatsApp channel (plan §13, the owner's file): one file, `owner.json`, in the folder of the plugin. It is
 * read again at each start, so a change takes effect at the next start. A missing file is the safe default: no alerts for any other
 * number, and the time zone of this computer. A file that is wrong is refused by its name only, never by its content.
 */
import { existsSync, readFileSync } from "node:fs";
import { CronError, Zone } from "@harness/cron";
import { GatewayError } from "../core/errors.ts";
import { inside } from "./paths.ts";
import type { SubscriptionLimits } from "./subscribe.ts";

const FILE = "owner.json";
/** The most days that one alert subscription may last, whatever the owner writes. */
const MOST_DAYS = 30;

export interface OwnerRules {
  /** Null when the owner has set up no destinations: `/subscribe` then says that alerts are not set up. */
  readonly subscriptions: SubscriptionLimits | undefined;
  /** The owner's zone, by its name. */
  readonly timezone: string;
}

/** The time zone of this computer: the default of the owner's zone, and the only one that the channel reads without the owner's file. */
export const computerZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

const KEYS = new Set(["subscriptions", "timezone"]);

function refused(problem: string): GatewayError {
  return new GatewayError("ERR_OWNER_RULES", `${FILE} is not right: ${problem}`);
}

function subscriptionsOf(value: unknown): SubscriptionLimits | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw refused("subscriptions must be an object");
  const { destinations, max_days } = value as Record<string, unknown>;
  if (!Array.isArray(destinations) || !destinations.every((id) => typeof id === "string"))
    throw refused("subscriptions.destinations must be a list of numbers");
  if (!Number.isInteger(max_days) || (max_days as number) < 1 || (max_days as number) > MOST_DAYS)
    throw refused(`subscriptions.max_days must be a whole number from 1 to ${MOST_DAYS}`);
  return { destinations, max_days: max_days as number };
}

/** The owner's rules as the file says them now. Nothing here is cached: the next start reads the file again. */
export function ownerRulesOf(appHome: string): OwnerRules {
  const path = inside(appHome, FILE);
  const written = existsSync(path) ? readFileSync(path, "utf8") : "{}";
  let parsed: unknown;
  try {
    parsed = JSON.parse(written);
  } catch {
    throw refused("it is not JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw refused("it must be one object");
  const unknown = Object.keys(parsed).find((key) => !KEYS.has(key));
  if (unknown !== undefined) throw refused(`the key ${unknown} is not one that the owner can set`);
  const { subscriptions, timezone } = parsed as Record<string, unknown>;
  const zone = timezone ?? computerZone();
  if (typeof zone !== "string") throw refused("timezone must be a name such as Europe/Athens");
  try {
    new Zone(zone);
  } catch (error) {
    if (error instanceof CronError) throw refused("timezone is not a time zone name");
    throw error;
  }
  return { subscriptions: subscriptionsOf(subscriptions), timezone: zone };
}
