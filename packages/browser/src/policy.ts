/**
 * Which addresses a page of the browser may reach. Only http and https, and no credentials in an address. Loopback and private
 * networks are refused unless the project allows that kind. Link-local, unspecified and reserved addresses are never allowed: the
 * metadata address of a cloud is link-local. A name is judged by its suffix here, and the run judges each address that the name
 * resolves to before it connects, so a public name that points inside is refused too.
 */

/** The kinds of address that a project may allow. Nothing is allowed by default. */
export interface Allowed {
  readonly loopback: boolean;
  readonly privateNetworks: boolean;
}

export const NOTHING_ALLOWED: Allowed = { loopback: false, privateNetworks: false };

export type Decision =
  { readonly allowed: true } | { readonly allowed: false; readonly reason: string };

const ALLOW: Decision = { allowed: true };
const refuse = (reason: string): Decision => ({ allowed: false, reason });

type Kind = "public" | "name" | "loopback" | "private" | "link-local" | "unspecified" | "reserved";

const IPV4 = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const NEVER: ReadonlySet<Kind> = new Set<Kind>(["link-local", "unspecified", "reserved"]);

function classify4(a: number, b: number): Kind {
  if (a === 0) return "unspecified";
  if (a === 127) return "loopback";
  if (a === 10) return "private";
  if (a === 172 && b >= 16 && b <= 31) return "private";
  if (a === 192 && b === 168) return "private";
  if (a === 100 && b >= 64 && b <= 127) return "private";
  if (a === 169 && b === 254) return "link-local";
  if (a >= 224) return "reserved";
  return "public";
}

/** The eight groups of an IPv6 address in its written form, or null when the text is not one. */
function groupsOf(text: string): number[] | null {
  const parts = text.split("::");
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(":") : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
  const fill = 8 - head.length - tail.length;
  if (parts.length === 1 && head.length !== 8) return null;
  if (parts.length === 2 && fill < 1) return null;
  const middle = parts.length === 2 ? new Array<string>(fill).fill("0") : [];
  const groups = [...head, ...middle, ...tail].map((part) => Number.parseInt(part, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff)
    ? groups
    : null;
}

function classify6(groups: readonly number[]): Kind {
  const at = (index: number): number => groups[index] ?? 0;
  if (groups.every((g) => g === 0)) return "unspecified";
  if (groups.slice(0, 7).every((g) => g === 0) && at(7) === 1) return "loopback";
  const mapped = groups.slice(0, 5).every((g) => g === 0) && at(5) === 0xffff;
  if (mapped) return classify4(at(6) >> 8, at(6) & 0xff);
  if ((at(0) & 0xffc0) === 0xfe80) return "link-local";
  if ((at(0) & 0xfe00) === 0xfc00) return "private";
  if ((at(0) & 0xff00) === 0xff00) return "reserved";
  return "public";
}

/** What kind of host a name or a written address is. Text that is no address of any kind is reserved, so it is refused. */
function kindOf(host: string): Kind {
  if (host.startsWith("[")) {
    const groups = groupsOf(host.slice(1, -1));
    return groups === null ? "reserved" : classify6(groups);
  }
  if (IPV4.test(host)) {
    const [a, b, c, d] = host.split(".").map(Number) as [number, number, number, number];
    if (a > 255 || b > 255 || c > 255 || d > 255) return "reserved";
    return classify4(a, b);
  }
  if (host.includes(":")) {
    const groups = groupsOf(host);
    return groups === null ? "reserved" : classify6(groups);
  }
  const name = host.toLowerCase();
  if (name === "localhost" || name.endsWith(".localhost")) return "loopback";
  if (name.endsWith(".local")) return "private";
  return "name";
}

function judge(kind: Kind, label: string, allowed: Allowed): Decision {
  if (kind === "public" || kind === "name") return ALLOW;
  if (NEVER.has(kind)) return refuse(`${kind} address ${label} is refused, always`);
  if (kind === "loopback" && allowed.loopback) return ALLOW;
  if (kind === "private" && allowed.privateNetworks) return ALLOW;
  return refuse(`${kind} address ${label} is refused unless the project allows it`);
}

/** The decision for one address that a page or a request names. */
export function decide(text: string, allowed: Allowed): Decision {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return refuse("not an address");
  }
  if (url.protocol === "about:") {
    return url.pathname === "blank" ? ALLOW : refuse("scheme about: is refused except about:blank");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return refuse(`scheme ${url.protocol} is refused`);
  }
  if (url.username !== "" || url.password !== "") {
    return refuse("credentials in an address are refused");
  }
  return judge(kindOf(url.hostname), url.hostname, allowed);
}

/** The decision for one address that a name resolved to, checked before the connection is made. Only a written address counts. */
export function decideAddress(address: string, allowed: Allowed): Decision {
  const kind = kindOf(address);
  if (kind === "name") return refuse(`${address} is not a written address`);
  return judge(kind, address, allowed);
}
