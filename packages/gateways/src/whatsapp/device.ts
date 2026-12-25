/**
 * The owner's WhatsApp account as a paired device of the kernel that acts for the owner (decision D49). The kernel decides a yes only from the
 * owner at this computer or from such a device, so the channel answers over the connection of this device. The token of the device is kept in
 * the folder of the plugin, mode 0600. The channel opens a connection of the device only to pass an answer on, and it never uses a connection
 * of the owner.
 */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KernelClient, KernelError, Token } from "@harness/protocol";
import { GatewayError } from "../core/errors.ts";
import { OwnerFileError, readOwnerOnly } from "./owner-only.ts";
import { ensurePluginFolder, inside } from "./paths.ts";

/** The name of the device in the kernel's list. It has no program prefix, so the kernel gives it the mark only on the owner's word. */
export const DEVICE_NAME = "WhatsApp account of the owner";
const FILE = "device.json";
/** The most bytes of the device's file: it holds an ID and a token, never more. */
const MOST_BYTES = 16 * 1024;

interface StoredDevice {
  readonly device_id: string;
  readonly token: string;
}

export const deviceFileOf = (appHome: string): string => inside(appHome, FILE);

/**
 * The owner allows the account to act for the owner. The owner makes an invitation that carries the mark; the system pairs the device with it.
 * The token is shown once, so it is written to the folder of the plugin at once.
 */
export async function allowApprovals(
  owner: KernelClient,
  system: KernelClient,
  appHome: string,
): Promise<string> {
  ensurePluginFolder(appHome);
  if (existsSync(deviceFileOf(appHome)))
    throw new GatewayError("ERR_DEVICE_EXISTS", "the WhatsApp account already acts for the owner");
  const { invitation } = await owner.call("trust.device_pair", { acts_for_owner: true });
  if (invitation === null)
    throw new GatewayError("ERR_DEVICE", "the kernel has given no invitation");
  const { device, device_token } = await system.call("trust.device_pair", {
    invitation: invitation.code,
    name: DEVICE_NAME,
  });
  if (device === null || device_token === null)
    throw new GatewayError("ERR_DEVICE", "the kernel has given no device");
  writeStored(appHome, { device_id: device.device_id, token: device_token });
  return device.device_id;
}

/**
 * The owner takes the mark back and removes the device. The next connection with its token is refused, and the file is removed. A device
 * that the kernel does not know any more is not an error here: the file is removed all the same.
 */
export async function denyApprovals(owner: KernelClient, appHome: string): Promise<void> {
  const file = deviceFileOf(appHome);
  if (!existsSync(file)) return;
  // Only the id is read here, and not checked against the rights: the owner can take a device back whatever its file looks like.
  const { device_id } = JSON.parse(readFileSync(file, "utf8")) as Partial<StoredDevice>;
  if (typeof device_id === "string") {
    try {
      await owner.call("trust.device_revoke", { device_id });
    } catch (error) {
      // intentionally ignored: the device is gone from the kernel already, and only the file is left to remove.
      if (!(error instanceof KernelError) || error.code !== "ERR_NOT_FOUND") throw error;
    }
  }
  rmSync(file, { force: true });
}

/** Whether a card can be answered here: a device file with the right rights is there. Its device is not asked. */
export function canAnswerHere(appHome: string): boolean {
  try {
    readStored(appHome);
    return true;
  } catch (error) {
    if (error instanceof GatewayError) return false;
    throw error;
  }
}

/**
 * Passes one answer on over the connection of the device, and closes that connection again. A device that is missing, has no right to its
 * file, or is refused by the kernel gives `ERR_DEVICE_UNAVAILABLE`. An answer that the kernel refuses comes back as the kernel's own error.
 */
export async function resolveWithDevice(
  appHome: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  let stored: StoredDevice;
  try {
    stored = readStored(appHome);
  } catch (error) {
    if (error instanceof GatewayError)
      throw new GatewayError("ERR_DEVICE_UNAVAILABLE", error.message);
    throw error;
  }
  let client: KernelClient;
  try {
    client = await KernelClient.connectWith({
      socketPath: join(appHome, "run", "kernel.sock"),
      token: new Token(stored.token),
    });
  } catch (error) {
    if (error instanceof KernelError || error instanceof GatewayError)
      throw new GatewayError("ERR_DEVICE_UNAVAILABLE", "the kernel does not take this device");
    throw error;
  }
  try {
    // The record names the device that decides, as the kernel knows it.
    const decided = { ...params, decided_by: { kind: "device", id: stored.device_id } };
    return await client.call("trust.approval_resolve", decided as never);
  } finally {
    await client.close();
  }
}

/** The stored device. A file that other people can read is refused: the token is a secret of this computer's owner only. */
function readStored(appHome: string): StoredDevice {
  const file = deviceFileOf(appHome);
  let text: string | null;
  try {
    text = readOwnerOnly(file, MOST_BYTES);
  } catch (error) {
    if (error instanceof OwnerFileError)
      throw new GatewayError("ERR_DEVICE_UNAVAILABLE", error.message);
    throw error;
  }
  if (text === null) throw new GatewayError("ERR_DEVICE_UNAVAILABLE", "no device is paired");
  const parsed = JSON.parse(text) as Partial<StoredDevice>;
  if (typeof parsed.device_id !== "string" || typeof parsed.token !== "string")
    throw new GatewayError("ERR_DEVICE_UNAVAILABLE", "the file of the device is not readable");
  return { device_id: parsed.device_id, token: parsed.token };
}

function writeStored(appHome: string, stored: StoredDevice): void {
  const file = deviceFileOf(appHome);
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, JSON.stringify(stored), { mode: 0o600 });
  renameSync(temporary, file);
}
