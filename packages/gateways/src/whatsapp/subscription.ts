/**
 * The alerts that the owner subscribes to (plan §13, R44): one destination, which the owner can take back, and an end time after which nothing
 * is sent. The record is kept in the folder of the plugin (mode 0600) and read at each pass, so taking it back takes effect at once.
 */
import { rmSync } from "node:fs";
import { GatewayError } from "../core/errors.ts";
import { canonicalId } from "./identity.ts";
import { isObject, writeKept } from "./kept.ts";
import { OwnerFileError, readPlain } from "./owner-only.ts";
import { ensurePluginFolder, inside } from "./paths.ts";

export interface Subscription {
  /** The canonical ID of the one chat that receives the alerts. */
  readonly destination: string;
  /** The alerts stop at this UTC time. */
  readonly until_utc: string;
}

const FILE = "alerts.json";
const MOST_BYTES = 64 * 1024;

const fileOf = (appHome: string): string => inside(appHome, FILE);

/** Subscribes one destination until a time. A new subscription replaces the old one: there is only one. */
export function subscribeAlerts(appHome: string, destination: string, untilUtc: string): void {
  if (canonicalId(destination) !== destination)
    throw new GatewayError("ERR_SUBSCRIPTION", "the destination is not a WhatsApp ID");
  if (!Number.isFinite(Date.parse(untilUtc)) || !untilUtc.endsWith("Z"))
    throw new GatewayError("ERR_SUBSCRIPTION", "the end of the subscription is a UTC time");
  ensurePluginFolder(appHome);
  const record: Subscription = { destination, until_utc: untilUtc };
  writeKept(fileOf(appHome), record);
}

/** Takes the subscription back. Nothing is sent to it from now on, and the alerts that wait are closed as not wanted. */
export function unsubscribeAlerts(appHome: string): void {
  rmSync(fileOf(appHome), { force: true });
}

/**
 * The subscription that is on, or undefined when there is none. A record that cannot be read is an error and not a subscription that is off:
 * the alerts then wait, and are not closed as not wanted.
 */
export function alertsSubscription(appHome: string): Subscription | undefined {
  let value: unknown;
  try {
    const text = readPlain(fileOf(appHome), MOST_BYTES);
    if (text === null) return undefined;
    value = JSON.parse(text);
  } catch (error) {
    // intentionally ignored: half a line, or a folder in the place of the file, is no record. That is said below.
    if (!(error instanceof SyntaxError) && !(error instanceof OwnerFileError)) throw error;
  }
  if (
    !isObject(value) ||
    typeof value.destination !== "string" ||
    !Number.isFinite(Date.parse(String(value.until_utc)))
  )
    throw new GatewayError("ERR_SUBSCRIPTION", "the record of the alerts cannot be read");
  return { destination: value.destination, until_utc: String(value.until_utc) };
}

/** Whether the subscription still runs at this moment (epoch milliseconds). */
export const isSubscribedAt = (subscription: Subscription, nowMs: number): boolean =>
  nowMs < Date.parse(subscription.until_utc);
