/**
 * Which addresses a page may reach. This is the one list of the project of addresses that a stranger may not lead us to; whoever needs such
 * a list takes this one. Only http and https, and no credentials in an address. Loopback and private networks are refused unless the project
 * opens that kind. Every other address that is not plainly outside is refused always: the one of the cloud's own data is link-local.
 *
 * A name says little. So a name is judged here by itself, and the door (`door.ts`) judges each address that it stands for, right before it
 * connects to exactly that one.
 */
import { BlockList, isIP } from "node:net";
import { type NetworkInterfaceInfo, networkInterfaces } from "node:os";

/** The kinds of address that a project may open. Nothing is open by default. */
export interface Allowed {
  readonly loopback: boolean;
  readonly privateNetworks: boolean;
}

export const NOTHING_ALLOWED: Allowed = { loopback: false, privateNetworks: false };

export type Decision =
  { readonly allowed: true } | { readonly allowed: false; readonly reason: string };

/** The networks of this computer, as `os.networkInterfaces()` gives them. */
export type Here = Readonly<Record<string, readonly NetworkInterfaceInfo[] | undefined>>;

const ALLOW: Decision = { allowed: true };
export const refuse = (reason: string): Decision => ({ allowed: false, reason });

type Kind = "public" | "loopback" | "private" | "link-local" | "unspecified" | "reserved";
type Family = "ipv4" | "ipv6";

/** The registers of the IANA for addresses with a special purpose, and two that providers use for themselves. */
const RANGES: Readonly<Record<Exclude<Kind, "public">, readonly string[]>> = {
  unspecified: ["0.0.0.0/8", "::/128"],
  loopback: ["127.0.0.0/8", "::1/128"],
  private: [
    "10.0.0.0/8",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "100.64.0.0/10",
    "fc00::/7",
    "fec0::/10",
  ],
  "link-local": ["169.254.0.0/16", "fe80::/10"],
  reserved: [
    // Protocols, documents, the old way to 6to4, measurements, many receivers at once, the future and everybody.
    ...["192.0.0.0/24", "192.0.2.0/24", "198.51.100.0/24", "203.0.113.0/24", "192.88.99.0/24"],
    ...["198.18.0.0/15", "224.0.0.0/4", "240.0.0.0/4"],
    // The inside of a cloud, although it looks like an address outside.
    "168.63.129.16/32",
    // Teredo and other protocols, documents, 6to4. Teredo and 6to4 carry another address, and nobody needs them any more.
    ...["2001::/23", "2001:db8::/32", "3fff::/20", "2002::/16"],
  ],
};
/** An IPv6 address outside of this has no place in the network of today, whatever it is. */
const GLOBAL6 = listOf(["2000::/3"]);
const LISTS = Object.entries(RANGES).map(
  ([kind, ranges]) => [kind as Exclude<Kind, "public">, listOf(ranges)] as const,
);

function listOf(ranges: readonly string[]): BlockList {
  const list = new BlockList();
  for (const range of ranges) {
    const [address = "", bits] = range.split("/");
    list.addSubnet(address, Number(bits), address.includes(":") ? "ipv6" : "ipv4");
  }
  return list;
}

interface Written {
  readonly address: string;
  readonly family: Family;
}

/**
 * An address as it counts. The resolver of the system writes the same one in more than one way, and two ranges carry an IPv4 address that the
 * connection goes to: IPv4-mapped, and NAT64, by which a network without IPv4 reaches the outside. There the address inside counts.
 */
function counted(text: string): Written | null {
  const family = isIP(text);
  if (family === 4) return { address: text, family: "ipv4" };
  // With a zone it is one of a single cable, and the list below has no word for that.
  if (family === 0 || text.includes("%")) return null;
  // One form for all: small hexadecimal groups, and `::` once.
  const [head = "", tail] = new URL(`http://[${text}]/`).hostname.slice(1, -1).split("::");
  const [first, last] = [head, tail ?? ""].map((part) => (part === "" ? [] : part.split(":")));
  const [front = [], back = []] = [first, last];
  const groups = [...front, ...new Array(8 - front.length - back.length).fill("0"), ...back].map(
    (group) => Number.parseInt(group, 16),
  );
  const beginning = groups.slice(0, 6).join(":");
  const [high = 0, low = 0] = groups.slice(6);
  if (beginning === "0:0:0:0:0:65535" || beginning === "100:65435:0:0:0:0")
    return { address: [high >> 8, high & 255, low >> 8, low & 255].join("."), family: "ipv4" };
  return { address: text, family: "ipv6" };
}

function kindOf(text: string, here: Here): Kind | null {
  if (isIP(text) === 6 && /^fe[89ab]/i.test(text)) return "link-local";
  const written = counted(text);
  if (written === null) return isIP(text) === 0 ? null : "reserved";
  const { address, family } = written;
  const found = LISTS.find(([, list]) => list.check(address, family));
  if (found !== undefined) return found[0];
  if (family === "ipv6" && !GLOBAL6.check(address, "ipv6")) return "reserved";
  return placeIn(here, written) ?? "public";
}

/** An address of this computer, or of the network beside it, can look like any other one outside. Every one of IPv6 does. */
function placeIn(here: Here, { address, family }: Written): "loopback" | "private" | null {
  const cards = Object.values(here).flatMap((all) => all ?? []);
  const mine = new BlockList();
  const near = new BlockList();
  for (const card of cards) {
    const own = card.family === "IPv6" ? "ipv6" : "ipv4";
    mine.addAddress(card.address.split("%")[0] ?? "", own);
    const bits = Number(card.cidr?.split("/")[1] ?? Number.NaN);
    if (Number.isInteger(bits) && bits > 0)
      near.addSubnet(card.address.split("%")[0] ?? "", bits, own);
  }
  if (mine.check(address, family)) return "loopback";
  return near.check(address, family) ? "private" : null;
}

function judge(kind: Kind, label: string, allowed: Allowed): Decision {
  if (kind === "public") return ALLOW;
  if (kind === "loopback" && allowed.loopback) return ALLOW;
  if (kind === "private" && allowed.privateNetworks) return ALLOW;
  const canBeOpened = kind === "loopback" || kind === "private";
  const when = canBeOpened ? "is refused unless the project allows it" : "is refused, always";
  return refuse(`${kind} address ${label} ${when}`);
}

/** A host as the address has it, without brackets and without the dots at its end that change nothing: `localhost..` is `localhost`. */
export const hostOf = (url: URL): string =>
  url.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "");

/** The decision for one address that a page or a request names. A name still has to be judged by what it stands for. */
export function decide(text: string, allowed: Allowed): Decision {
  if (!URL.canParse(text)) return refuse("not an address");
  const url = new URL(text);
  if (url.protocol === "about:")
    return url.href === "about:blank"
      ? ALLOW
      : refuse("scheme about: is refused except about:blank");
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return refuse(`scheme ${url.protocol} is refused`);
  if (url.username !== "" || url.password !== "")
    return refuse("credentials in an address are refused");
  return decideHost(hostOf(url), allowed);
}

/** The decision for a host by itself: a written address, or a name whose end says already that it is not outside. */
export function decideHost(host: string, allowed: Allowed): Decision {
  if (isIP(host) !== 0) return decideAddress(host, allowed);
  if (/^(?:.+\.)?localhost$/i.test(host)) return judge("loopback", host, allowed);
  if (/^(?:.+\.)?local$/i.test(host)) return judge("private", host, allowed);
  return host === "" ? refuse("the address names no host") : ALLOW;
}

/** Ends that no name of the internet has. Whoever knows one knows it from inside of some network, or it is for nobody. */
const INSIDE = new Set(
  "alt arpa corp domain home host internal intranet invalid lan local localdomain localhost onion private test workgroup".split(
    " ",
  ),
);
const LABEL = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/i;
const LONGEST_NAME = 253;

/**
 * The decision for a name that nobody here can look up and the proxy of a company could. Its form says only that it may be one of the internet.
 * Where it leads, the proxy alone knows, so this is asked only when the person has written that it may (`names` in `config/network.json`).
 */
export function decideName(host: string): Decision {
  const labels = host.split(".");
  const end = labels.at(-1) ?? "";
  const isOne =
    labels.length > 1 &&
    host.length <= LONGEST_NAME &&
    labels.every((label) => LABEL.test(label)) &&
    /[a-z]/i.test(end);
  return isOne && !INSIDE.has(end.toLowerCase()) ? ALLOW : refuse("it is no name of the internet");
}

/** The decision for one written address, for example one that a name stands for. */
export function decideAddress(
  address: string,
  allowed: Allowed,
  here: Here = networkInterfaces(),
): Decision {
  const kind = kindOf(address, here);
  if (kind === null) return refuse(`${address} is not a written address`);
  return judge(kind, address, allowed);
}

/** Whether an address is this computer itself, also by an address of one of its cards. */
export const isHere = (address: string, here: Here = networkInterfaces()): boolean =>
  kindOf(address, here) === "loopback";
