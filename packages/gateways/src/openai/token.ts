/**
 * The token of the local API (plan §B "token digest"). Only the SHA-256 digest is kept on disk, in a file that only the owner can
 * read. The token itself is shown once, when it is made, and is never written anywhere.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, stat, writeFile } from "node:fs/promises";
import { GatewayError } from "../core/errors.ts";

export const TOKEN_PREFIX = "hxk_";
const HEX_DIGEST = /^[0-9a-f]{64}$/;

export function digestOf(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}

/** Makes a token and writes its digest to a new file with mode 0600. An existing file is never replaced. */
export async function createToken(file: string): Promise<string> {
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  await writeFile(file, `${digestOf(token).toString("hex")}\n`, { mode: 0o600, flag: "wx" });
  return token;
}

/** The digest in the file. Refused when the file is readable by anyone but the owner. */
export async function loadDigest(file: string): Promise<Buffer> {
  const info = await stat(file);
  if ((info.mode & 0o077) !== 0)
    throw new GatewayError(
      "ERR_TOKEN_FILE",
      "the token file is readable by others; set it to 0600",
    );
  const text = (await readFile(file, "utf8")).trim();
  if (!HEX_DIGEST.test(text))
    throw new GatewayError("ERR_TOKEN_FILE", "the token file does not hold a digest");
  return Buffer.from(text, "hex");
}

/** Compares digests in constant time. The token itself is hashed first, so its length does not leak through the comparison. */
export function tokenMatches(presented: string, digest: Buffer): boolean {
  const candidate = digestOf(presented);
  return candidate.length === digest.length && timingSafeEqual(candidate, digest);
}
