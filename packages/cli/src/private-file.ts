/** Replaces a file of the person as a whole, so nobody ever reads half of it. Only this user can read it. */
import { randomBytes } from "node:crypto";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";

export async function writePrivate(place: string, text: string): Promise<void> {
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
