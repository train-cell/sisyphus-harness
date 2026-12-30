/**
 * `$APP_HOME/config/network.json`: the proxy that the network of a company wants, and the certificates with which it signs. The kernel reads the
 * same file for the requests to a provider (`provider/company.rs`), the radar for its pages (`radar/company.py`), and this program for pages,
 * searches and tool servers. Nothing of it comes from the environment, and nobody goes around a proxy that is written there: a file that does not count stops
 * whoever would need it.
 */

import { X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { getCACertificates } from "node:tls";
import type { NetworkWhy } from "@harness/bff/wire";
import type { CompanyProxy } from "@harness/browser";
import { UsageError } from "../errors.ts";
import { lookAt } from "../look-at.ts";
import { isSecretName } from "../models/settings.ts";
import { mustBeOwn, ownSettings } from "../private-file.ts";

export const NETWORK_FILE = "config/network.json";
const MOST_BYTES = 4_096;
const MOST_CERTIFICATES = 1 << 20;
const PEM = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;
const MOST_USER = 256;
/** The variables that other programs take a proxy from. They are only named, never used. */
const VARIABLES = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"];

export interface Company {
  readonly proxy?: CompanyProxy;
  /** The name of the stored key that is the password of the person there. Only the kernel can read it. */
  readonly passwordKey?: string;
  /** Every certificate that counts, those of the program too. */
  readonly ca?: readonly string[];
}

/** Something in the file is wrong. The page of the diagnosis says its kind in its own language. */
export class NetworkFileWrong extends UsageError {
  readonly why: NetworkWhy;
  constructor(why: NetworkWhy, says: string) {
    super(`${NETWORK_FILE} ${says}`);
    this.why = why;
  }
}
type Kind = Exclude<NetworkWhy["kind"], "unknown_word">;
const wrong = (kind: Kind, why: string): UsageError =>
  new NetworkFileWrong({ kind }, `cannot be read: ${why}`);

/** Empty without the file. */
export async function readCompany(appHome: string): Promise<Company> {
  const found = await ownSettings(appHome, NETWORK_FILE, MOST_BYTES);
  const { proxy, certificates, user, password_key, names, ...others } = found ?? {};
  const [strange] = Object.keys(others);
  if (strange !== undefined)
    throw new NetworkFileWrong(
      { kind: "unknown_word", word: strange },
      `has "${strange}", which nobody knows`,
    );
  // The kernel takes it as an address that is not there, too.
  const isThere = (value: unknown) => value !== undefined && value !== null;
  if (isThere(names) && names !== "proxy")
    throw wrong("names", `"names" is "proxy", or it is not there`);
  const passwordKey =
    isThere(user) || isThere(password_key) ? personIn(isThere(proxy), user, password_key) : null;
  return {
    ...(isThere(proxy)
      ? {
          proxy: {
            ...proxyIn(proxy),
            ...(isThere(names) ? { takesNames: true } : {}),
            ...(passwordKey === null ? {} : { wantsPassword: true }),
          },
        }
      : {}),
    ...(passwordKey === null ? {} : { passwordKey }),
    ...(isThere(certificates) ? { ca: await certificatesIn(appHome, certificates) } : {}),
  };
}

/** The name of the key. No error repeats it: somebody can have written the key itself there. */
function personIn(hasProxy: boolean, user: unknown, key: unknown): string {
  if (!hasProxy || user === undefined || user === null || key === undefined || key === null)
    throw wrong("user_and_key", `"user" and "password_key" go together, with a proxy`);
  const isFit =
    typeof user === "string" && /^[^:\p{Cc}]+$/u.test(user) && Buffer.byteLength(user) <= MOST_USER;
  if (!isFit) throw wrong("user", `"user" is a name without a colon`);
  if (typeof key !== "string" || !isSecretName(key))
    throw wrong("key_name", `"password_key" is the NAME of a stored key, and never the key itself`);
  return key;
}

/** The same form as the kernel takes. A password would stand in a file that programs read again and again, so there is none. */
function proxyIn(proxy: unknown): CompanyProxy {
  const [, name, number, port] =
    /^http:\/\/(?:([A-Za-z0-9.-]+)|\[([0-9a-f:.]+)\]):(\d{1,5})\/?$/i.exec(String(proxy)) ?? [];
  const host = name ?? number;
  if (host === undefined || Number(port) < 1 || Number(port) > 65_535)
    throw wrong("proxy", `"proxy" is http://HOST:PORT, without a user, a password or a path`);
  return { host, port: Number(port) };
}

async function certificatesIn(appHome: string, name: unknown): Promise<readonly string[]> {
  if (typeof name !== "string" || name === "")
    throw wrong("certificates", `"certificates" is the name of a file with certificates (PEM)`);
  const place = isAbsolute(name) ? name : join(appHome, "config", name);
  const found = await lookAt(place);
  if (found?.isFile() !== true)
    throw wrong("certificates_missing", "the file of certificates is not there");
  await mustBeOwn(
    place,
    wrong("certificates_others_change", "others can change the file of certificates"),
  );
  if (found.size > MOST_CERTIFICATES)
    throw wrong("certificates_too_large", "the file of certificates is too large");
  const own = ((await readFile(place, "utf8")).match(PEM) ?? []).filter(isCertificate);
  if (own.length === 0) throw wrong("certificates_none", "the file of certificates has none (PEM)");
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

/** The variables of the environment that name a proxy, as they are written there. */
export const proxyVariables = (
  env: Readonly<Record<string, string | undefined>>,
): readonly string[] =>
  VARIABLES.flatMap((name) => [name, name.toLowerCase()]).filter(
    (name) => (env[name] ?? "") !== "",
  );
