/**
 * What may not stand in a report of a problem (plan §15): a credential, the home folder of the person, their name and the one of the
 * computer. The bundle and `doctor --json` say little that could have them, and whatever they say goes through here all the same.
 */
import { hostname, userInfo } from "node:os";
import { basename } from "node:path";
import { byForm } from "@harness/tools";

export interface Personal {
  readonly home: string | undefined;
  /** Names of the person and of the computer. */
  readonly names: readonly string[];
}

/** How many texts had one of them. */
export interface Tally {
  credentials: number;
  home: number;
  names: number;
}

/** A shorter name would match inside ordinary words, so it is not taken out. */
const SHORTEST_NAME = 4;

/** The names of the person and of the computer, as this computer knows them. */
export function personalOf(home: string | undefined): Personal {
  const host = hostname();
  const names = [host, host.replace(/\..*$/, "")];
  try {
    names.push(userInfo().username);
  } catch {
    // intentionally ignored: a computer without a user name has only the host name to hide
  }
  if (home !== undefined) names.push(basename(home));
  return { home, names };
}

/** Every text of a value without them. Other values are kept as they are. */
export function cleaned(value: unknown, personal: Personal): { value: unknown; tally: Tally } {
  const tally: Tally = { credentials: 0, home: 0, names: 0 };
  // A Mac writes the letters of a file name in pieces: the accent stands beside its letter. The same name counts in both ways.
  const names = [...new Set(personal.names.map((name) => name.normalize("NFC")))]
    .filter((name) => name.length >= SHORTEST_NAME)
    .sort((left, right) => right.length - left.length);
  const folder = personal.home?.normalize("NFC").replace(/\/+$/, "") ?? "";
  // The folder of somebody whose name begins the same way is another one.
  const literal = folder.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  const home = folder === "" ? null : new RegExp(`${literal}(?![\\p{L}\\p{N}_-])`, "u");
  const textOf = (text: string): string => {
    const whole = text.normalize("NFC");
    let clean = byForm(whole);
    if (clean !== whole) tally.credentials += 1;
    const take = (what: string | RegExp, instead: string): number => {
      const parts = clean.split(what);
      clean = parts.join(instead);
      return parts.length - 1;
    };
    if (home !== null) tally.home += take(home, "~");
    for (const name of names) tally.names += take(name, "[name]");
    return clean;
  };
  const withoutIn = (one: unknown): unknown => {
    if (typeof one === "string") return textOf(one);
    if (Array.isArray(one)) return one.map(withoutIn);
    if (typeof one !== "object" || one === null) return one;
    return Object.fromEntries(Object.entries(one).map(([key, item]) => [key, withoutIn(item)]));
  };
  return { value: withoutIn(value), tally };
}
