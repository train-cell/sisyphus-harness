/**
 * The address of the home-network listener (plan Appendix C "Home network"). It is one private IPv4 address of this computer, and never one
 * of a tunnel or a VPN: a tunnel leads outside the house, and the page would go with it. The choice is a pure function of the list of
 * interfaces, so each refusal is tested with a recorded list.
 */

/** One address of an interface, as `os.networkInterfaces()` gives it. */
export interface Lan {
  readonly address: string;
  readonly family: string | number;
  readonly internal: boolean;
}

export type Interfaces = Readonly<Record<string, readonly Lan[] | undefined>>;

export interface HomeAddress {
  readonly address: string;
  /** The name of the interface, for the terminal: `en0`. */
  readonly name: string;
}

/** Names of the interfaces that carry traffic out of the house: VPNs, tunnels and the like. */
const TUNNEL = /^(?:utun|ipsec|ppp|tun|tap|wg|tailscale|zt)/;

export type HomeRefusal =
  | "ERR_HOME_FORM"
  | "ERR_HOME_WILDCARD"
  | "ERR_HOME_LOOPBACK"
  | "ERR_HOME_LINK_LOCAL"
  | "ERR_HOME_PUBLIC"
  | "ERR_HOME_NOT_HERE"
  | "ERR_HOME_VPN";

/** A refusal with its own code, so that the terminal and the tests say which rule was broken. */
export class HomeAddressError extends Error {
  readonly code: HomeRefusal;

  constructor(code: HomeRefusal, message: string) {
    super(message);
    this.code = code;
  }
}

const FOUR = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** The address that the home-network listener takes, or the reason why this one may not be taken. */
export function chooseHomeAddress(requested: string, interfaces: Interfaces): HomeAddress {
  const match = FOUR.exec(requested);
  const octets = match === null ? [] : match.slice(1).map(Number);
  if (octets.length !== 4 || octets.some((octet) => octet > 255))
    throw new HomeAddressError(
      "ERR_HOME_FORM",
      "the home address is an IPv4 address such as 192.168.1.20",
    );
  const [first = -1, second = -1] = octets;
  const address = octets.join(".");
  if (first === 0)
    throw new HomeAddressError(
      "ERR_HOME_WILDCARD",
      "the home address has to be one address, not all of them",
    );
  if (first === 127)
    throw new HomeAddressError(
      "ERR_HOME_LOOPBACK",
      "the loopback address is this computer alone, which the local page already has",
    );
  if (first === 169 && second === 254)
    throw new HomeAddressError(
      "ERR_HOME_LINK_LOCAL",
      "a link-local address is not reached from the house",
    );
  const isPrivate =
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168);
  if (!isPrivate)
    throw new HomeAddressError(
      "ERR_HOME_PUBLIC",
      "only a private address (10., 172.16–31., 192.168.) is taken for the home network",
    );
  const found = Object.entries(interfaces).flatMap(([name, list]) =>
    (list ?? [])
      .filter((lan) => lan.address === address && lan.family !== 6 && lan.family !== "IPv6")
      .map(() => name),
  );
  if (found.length === 0)
    throw new HomeAddressError(
      "ERR_HOME_NOT_HERE",
      `the address ${address} is not on this computer`,
    );
  const home = found.find((name) => !TUNNEL.test(name));
  if (home === undefined)
    throw new HomeAddressError(
      "ERR_HOME_VPN",
      `the address ${address} belongs to a VPN or a tunnel (${found.join(", ")})`,
    );
  return { address, name: home };
}
