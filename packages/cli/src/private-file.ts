/** Files of the person: one is replaced as a whole, and settings that lead somewhere count only when nobody else can change them. */
import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseStrict } from "@harness/protocol";
import { messageOf } from "./cause.ts";
import { UsageError } from "./errors.ts";
import { lookAt } from "./look-at.ts";

/** Nobody ever reads half of it, and only this user can read it. */
export async function writePrivate(place: string, text: string | Uint8Array): Promise<void> {
  await mkdir(dirname(place), { recursive: true, mode: 0o700 });
  const part = `${place}.${randomBytes(6).toString("hex")}`;
  try {
    const handle = await open(part, "wx", 0o600);
    try {
      await handle.writeFile(text);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(part, place);
  } finally {
    await rm(part, { force: true });
  }
}

/** One value of a settings file of the app folder, or null without the file. `file` is its name below that folder. */
export async function ownSettings(
  appHome: string,
  file: string,
  mostBytes: number,
): Promise<Readonly<Record<string, unknown>> | null> {
  const place = join(appHome, file);
  let text: string;
  try {
    text = await readFile(place, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  await mustBeOwn(place, `${file} cannot be read: others can change it`);
  let found: unknown;
  try {
    found = parseStrict(text, mostBytes);
  } catch (error) {
    // Which of the many files it is, the person has to read as well.
    throw new UsageError(`${file} cannot be read: ${messageOf(error)}`);
  }
  if (typeof found !== "object" || found === null || Array.isArray(found))
    throw new UsageError(`${file} cannot be read: it is one object, as { "name": … }`);
  return found as Readonly<Record<string, unknown>>;
}

/** The kernel says the same about its files: whoever can write here would decide in the place of the person. */
export async function mustBeOwn(place: string, why: string | UsageError): Promise<void> {
  const found = await lookAt(place);
  const isOwn = found !== null && (found.uid === 0 || found.uid === process.getuid?.());
  if (!isOwn || (found.mode & 0o022) !== 0)
    throw typeof why === "string" ? new UsageError(why) : why;
}
