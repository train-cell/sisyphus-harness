/**
 * The alerts that the owner subscribes to (plan §13, R44): one destination, which the owner can take back, and an end time after which nothing
 * is sent. The record is kept in the folder of the plugin (mode 0600) and read at each pass, so taking it back takes effect at once.
 */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { GatewayError } from "../core/errors.ts";
import { canonicalId } from "./identity.ts";
import { ensurePluginFolder, inside } from "./paths.ts";

export interface Subscription {
  /** The canonical ID of the one chat that receives the alerts. */
  readonly destination: string;
  /** The alerts stop at this UTC time. */
  readonly until_utc: string;
}

const FILE = "alerts.json";

const fileOf = (appHome: string): string => inside(appHome, FILE);

/** Subscribes one destination until a time. A new subscription replaces the old one: there is only one. */
export function subscribeAlerts(appHome: string, destination: string, untilUtc: string): void {
  if (canonicalId(destination) !== destination)
    throw new GatewayError("ERR_SUBSCRIPTION", "the destination is not a WhatsApp ID");
  if (!Number.isFinite(Date.parse(untilUtc)) || !untilUtc.endsWith("Z"))
    throw new GatewayError("ERR_SUBSCRIPTION", "the end of the subscription is a UTC time");
  ensurePluginFolder(appHome);
  const file = fileOf(appHome);
  const temporary = `${file}.tmp`;
  const record: Subscription = { destination, until_utc: untilUtc };
  writeFileSync(temporary, JSON.stringify(record), { mode: 0o600 });
  renameSync(temporary, file);
}

/** Takes the subscription back. Nothing is sent to it from now on, and the alerts that wait are closed as not wanted. */
export function unsubscribeAlerts(appHome: string): void {
  rmSync(fileOf(appHome), { force: true });
}

/** The subscription that is on, or undefined when there is none. A file that cannot be read is an error, not no subscription. */
export function alertsSubscription(appHome: string): Subscription | undefined {
  const file = fileOf(appHome);
  if (!existsSync(file)) return undefined;
  const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<Subscription>;
  if (typeof parsed.destination !== "string" || typeof parsed.until_utc !== "string")
    throw new GatewayError("ERR_SUBSCRIPTION", "the record of the alerts cannot be read");
  return { destination: parsed.destination, until_utc: parsed.until_utc };
}

/** Whether the subscription still runs at this moment (epoch milliseconds). */
export const isSubscribedAt = (subscription: Subscription, nowMs: number): boolean =>
  nowMs < Date.parse(subscription.until_utc);
