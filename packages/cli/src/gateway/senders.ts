/**
 * Who may send webhooks here, and which jobs of the calendar they start (plan H9). `gateway hook`, `gateway hooks`, `gateway unhook` and
 * the page do it with the same functions. The secret of a sender is in the kernel; the file has its name.
 */
import { randomBytes } from "node:crypto";
import { CronService, SystemClock } from "@harness/cron";
import { roomOf, waitingRows } from "@harness/gateways";
import type { KernelClient } from "@harness/protocol";
import { UsageError } from "../errors.ts";
import { inTurn } from "../in-turn.ts";
import type { KernelDoor } from "../kernel.ts";
import { HOOKS_FILE, readHooks, writeHooks } from "./hooks-file.ts";

const NAME = /^[a-z][a-z0-9-]{0,39}$/;
const EVENT = /^[a-z][a-z0-9_]{0,63}$/;
/** Up to four keys: while a sender changes its key, the old one and the new one count. */
const SECRET = /^whsec_[A-Za-z0-9+/]{32,88}={0,2}(?: whsec_[A-Za-z0-9+/]{32,88}={0,2}){0,3}$/;

type Door = Pick<KernelDoor, "appHome" | "hasHome" | "owner" | "system">;

export interface Sender {
  readonly name: string;
  readonly event: string;
  /** The name of its secret in the kernel. */
  readonly secret: string;
}

export interface SenderNow extends Sender {
  readonly has_secret: boolean;
  /** Its messages that no job has taken yet. */
  readonly waiting: number;
  /** The active jobs that a message of it starts, by their names. */
  readonly starts: readonly string[];
}

export const secretOf = (name: string): string => `webhook.${name}`;

export function senderName(name: string): string {
  if (NAME.test(name)) return name;
  throw new UsageError("NAME has small letters, digits and dashes, and begins with a letter");
}

export function eventName(event: string | undefined): string {
  if (event !== undefined && EVENT.test(event)) return event;
  throw new UsageError("--event has small letters, digits and _, and begins with a letter");
}

/** It may be a key of something else, so it is not repeated. */
export function givenSecret(value: string): string {
  if (SECRET.test(value)) return value;
  throw new UsageError(
    "the secret of a sender begins with whsec_ and goes on in base64, for 24 to 64 bytes",
  );
}

export const newSecret = (): string => `whsec_${randomBytes(32).toString("base64")}`;

export async function sendersOf(kernel: Door): Promise<SenderNow[]> {
  const hooks = [...(await readHooks(kernel.appHome)).values()];
  const system = kernel.hasHome && hooks.length > 0 ? await kernel.system() : null;
  return Promise.all(hooks.map(async (hook) => ({ ...hook, ...(await stateOf(system, hook)) })));
}

async function stateOf(
  system: KernelClient | null,
  { name, secret, event }: Sender,
): Promise<Pick<SenderNow, "has_secret" | "waiting" | "starts">> {
  if (system === null) return { has_secret: false, waiting: 0, starts: [] };
  const [{ is_set }, rows, starts] = await Promise.all([
    system.call("trust.secret_status", { name: secret }),
    waitingRows(system, roomOf(name)),
    startedBy(system, event),
  ]);
  return { has_secret: is_set, waiting: rows.length, starts };
}

/** The names of the active jobs that wait for this event. */
export async function startedBy(system: KernelClient, event: string): Promise<string[]> {
  const calendar = new CronService({ call: system.call.bind(system), clock: new SystemClock() });
  return (await calendar.startedBy(event)).map((job) => job.name);
}

/** Sets a sender up. With `replaces` the one with this name gets another event and secret, and its old secret counts no more. */
export async function setSender(
  kernel: Door,
  sender: { readonly name: string; readonly event: string; readonly secret: string },
  { replaces }: { readonly replaces: boolean },
): Promise<Sender> {
  const name = senderName(sender.name);
  const hook = { name, secret: secretOf(name), event: eventName(sender.event) };
  const value = givenSecret(sender.secret);
  return inTurn(kernel, HOOKS_FILE, async () => {
    const before = await readHooks(kernel.appHome);
    if (before.has(name) && !replaces) throw new SenderExists(`a sender is called ${name} by now`);
    // First the secret: a hook without one would refuse its first messages.
    await (await kernel.owner()).call("trust.secret_set", { name: hook.secret, value });
    await writeHooks(kernel.appHome, new Map([...before, [name, hook]]));
    return hook;
  });
}

/** Takes nothing of this sender any more, from the next message on, and forgets its secret. */
export async function dropSender(kernel: Door, name: string): Promise<void> {
  senderName(name);
  const read = async () => {
    const hooks = new Map(await readHooks(kernel.appHome));
    const hook = hooks.get(name);
    if (hook === undefined) throw new NoSender(`no sender is called ${name}`);
    return { hooks, hook };
  };
  // A name that nobody has starts no kernel.
  await read();
  await inTurn(kernel, HOOKS_FILE, async () => {
    const { hooks, hook } = await read();
    hooks.delete(name);
    await writeHooks(kernel.appHome, hooks);
    await (await kernel.owner()).call("trust.secret_delete", { name: hook.secret });
  });
}

export class NoSender extends Error {
  readonly code = "ERR_NOT_FOUND";
}

class SenderExists extends Error {
  readonly code = "ERR_EXISTS";
}
