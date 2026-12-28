/**
 * The host in `$APP_HOME/config/telemetry.json`, for the page of the privacy settings (decision D72). The kernel reads the same file with
 * the same rules when the owner asks for an export, and only the kernel decides (crates/harness-kernel/src/methods/trace.rs). Nothing of a
 * file that does not count is shown: somebody could have put a key there.
 */
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseStrict } from "@harness/protocol";
import { thisComputer } from "@harness/runtime";
import { FILE } from "./words.ts";

/** `none`: no address is set. `broken`: something stands there that does not count, so nothing can go. */
export type Collector = { readonly host: string; readonly isHere: boolean } | "none" | "broken";

const MOST_BYTES = 64 << 10;
/** A number of this computer. A name like `localhost` can lead anywhere. */
const HERE = "127\\.0\\.0\\.1|\\[::1\\]";
const PORT = "(?::([1-9][0-9]{0,4}))?";
const PART = "/(?!\\.{1,2}(?:/|$))[A-Za-z0-9._:-]+";
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const ADDRESSES = [
  new RegExp(`^http://((?:${HERE})${PORT})(?:${PART})+$`),
  new RegExp(`^https://(${LABEL}(?:\\.${LABEL})*${PORT})(?:${PART})+$`),
];

/** No name ends in a number. What does is an address, and it has one spelling: `2130706433` and `127.1` lead where nobody reads it. */
const ENDS_IN_A_NUMBER = /(?:^|\.)(?:[0-9]+|0x[0-9a-f]*)$/;
const BYTE = "(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])";
const FOUR_NUMBERS = new RegExp(`^${BYTE}(?:\\.${BYTE}){3}$`);

/** The name of a stored key, as `key set` takes it. */
const KEY = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const HEADER = /^[a-z0-9-]+$/;
/** They say where a message goes or where it ends (`RESERVED` in crates/harness-trust/src/secrets/broker/grant.rs). */
const NO_KEY_HERE = new Set(
  "connection content-length content-type cookie expect host proxy-authorization te transfer-encoding upgrade".split(
    " ",
  ),
);

/** Whether a host is this computer itself. `127.0.0.1.example` only looks like it. */
export const isHere = (host: string): boolean =>
  thisComputer(new URL(`http://${host}`).hostname) === "number";

export async function collectorIn(appHome: string): Promise<Collector> {
  const place = join(appHome, FILE);
  try {
    const folder = await lstat(join(appHome, "config"));
    const file = await lstat(place);
    if (!folder.isDirectory() || !file.isFile() || file.size > MOST_BYTES) return "broken";
    if (![folder, file].every(({ uid, mode }) => uid === process.getuid?.() && !(mode & 0o022)))
      return "broken";
    return collectorOf(parseStrict(await readFile(place, "utf8"), MOST_BYTES));
  } catch (error) {
    // intentionally ignored: why it cannot be read is said by `trace export`, which asks the kernel
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "none" : "broken";
  }
}

function collectorOf(value: unknown): Collector {
  const { otlp = null } = membersOf(value, "otlp");
  if (otlp === null) return "none";
  const { url, key, header } = membersOf(otlp, "url", "key", "header");
  if (typeof url !== "string" || !isKeyOf(key, header)) return "broken";
  const [host, port] = ADDRESSES.map((one) => one.exec(url)?.slice(1)).find(Boolean) ?? [];
  if (host === undefined || Number(port ?? 1) > 65_535) return "broken";
  const name = host.replace(/:[0-9]+$/, "");
  if (name.length > 253 || (ENDS_IN_A_NUMBER.test(name) && !FOUR_NUMBERS.test(name)))
    return "broken";
  return { host, isHere: isHere(host) };
}

/** Whether the key is stored only the kernel knows. */
function isKeyOf(key: unknown, header: unknown): boolean {
  if (key === undefined) return header === undefined;
  if (typeof key !== "string" || !KEY.test(key)) return false;
  if (header === undefined) return true;
  return typeof header === "string" && HEADER.test(header) && !NO_KEY_HERE.has(header);
}

/** An object that has nothing else than these names. */
function membersOf(value: unknown, ...names: string[]): Readonly<Record<string, unknown>> {
  const isPlain = typeof value === "object" && value !== null && !Array.isArray(value);
  if (!isPlain || Object.keys(value).some((key) => !names.includes(key)))
    throw new Error("wrong shape");
  return value as Readonly<Record<string, unknown>>;
}
