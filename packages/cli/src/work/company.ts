/**
 * `$APP_HOME/config/network.json`: the proxy that the network of a company wants, and the certificates with which it signs. The kernel reads the
 * same file for the requests to a provider (`provider/company.rs`), and this program for pages and searches. Nothing of it comes from the
 * environment, and nobody goes around a proxy that is written there: a file that does not count stops whoever would need it.
 */

import { X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { getCACertificates } from "node:tls";
import type { CompanyProxy } from "@harness/browser";
import { parseStrict } from "@harness/protocol";
import { UsageError } from "../errors.ts";
import { lookAt } from "../look-at.ts";

export const NETWORK_FILE = "config/network.json";
const MOST_BYTES = 4_096;
const MOST_CERTIFICATES = 1 << 20;
const PEM = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;
/** The variables that other programs take a proxy from. They are only named, never used. */
const VARIABLES = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"];

export interface Company {
  readonly proxy?: CompanyProxy;
  /** Every certificate that counts, those of the program too. */
  readonly ca?: readonly string[];
}

const wrong = (why: string): UsageError => new UsageError(`${NETWORK_FILE} cannot be read: ${why}`);

/** Empty without the file. */
export async function readCompany(appHome: string): Promise<Company> {
  const place = join(appHome, NETWORK_FILE);
  let text: string;
  try {
    text = await readFile(place, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  await mustBeOwn(place, "it");
  const found = parseStrict(text, MOST_BYTES) as Readonly<Record<string, unknown>> | null;
  const { proxy, certificates, ...others } = found ?? {};
  const [strange] = Object.keys(others);
  if (strange !== undefined)
    throw new UsageError(`${NETWORK_FILE} has "${strange}", which nobody knows`);
  return {
    ...(proxy === undefined || proxy === null ? {} : { proxy: proxyIn(proxy) }),
    ...(certificates === undefined || certificates === null
      ? {}
      : { ca: await certificatesIn(appHome, certificates) }),
  };
}

/** The same form as the kernel takes. A password would stand in a file that programs read again and again, so there is none. */
function proxyIn(proxy: unknown): CompanyProxy {
  const [, name, number, port] =
    /^http:\/\/(?:([A-Za-z0-9.-]+)|\[([0-9a-f:.]+)\]):(\d{1,5})\/?$/i.exec(String(proxy)) ?? [];
  const host = name ?? number;
  if (host === undefined || Number(port) < 1 || Number(port) > 65_535)
    throw wrong(`"proxy" is http://HOST:PORT, without a user, a password or a path`);
  return { host, port: Number(port) };
}

async function certificatesIn(appHome: string, name: unknown): Promise<readonly string[]> {
  if (typeof name !== "string" || name === "")
    throw wrong(`"certificates" is the name of a file with certificates (PEM)`);
  const place = isAbsolute(name) ? name : join(appHome, "config", name);
  const found = await lookAt(place);
  if (found?.isFile() !== true) throw wrong("the file of certificates is not there");
  await mustBeOwn(place, "the file of certificates");
  if (found.size > MOST_CERTIFICATES) throw wrong("the file of certificates is too large");
  const own = ((await readFile(place, "utf8")).match(PEM) ?? []).filter(isCertificate);
  if (own.length === 0) throw wrong("the file of certificates has none (PEM)");
  return [...getCACertificates("default"), ...own];
}

function isCertificate(pem: string): boolean {
  try {
    return new X509Certificate(pem).raw.length > 0;
  } catch {
    // intentionally ignored: what cannot be read trusts nobody
    return false;
  }
}

/** Whoever can write here could lead every page to themselves. The kernel says the same about its files. */
async function mustBeOwn(place: string, what: string): Promise<void> {
  const found = await lookAt(place);
  const isOwn = found !== null && (found.uid === 0 || found.uid === process.getuid?.());
  if (!isOwn || (found.mode & 0o022) !== 0) throw wrong(`others can change ${what}`);
}

/** The variables of the environment that name a proxy, as they are written there. */
export const proxyVariables = (
  env: Readonly<Record<string, string | undefined>>,
): readonly string[] =>
  VARIABLES.flatMap((name) => [name, name.toLowerCase()]).filter(
    (name) => (env[name] ?? "") !== "",
  );
