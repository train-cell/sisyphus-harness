/**
 * What a page of the Studio is, and which one an address means. The pages themselves are collected in `pages.ts` and `organs.ts`.
 */
import type { ComponentType } from "react";
import { partsOf } from "../ui/address.ts";
import type { Sign } from "../ui/icons.tsx";
import type { Language } from "../ui/layout.ts";

/** In the order in which a person sees them. */
export const AREAS = ["work", "review", "history", "learn", "settings"] as const;
export type Area = (typeof AREAS)[number];
/** The address that the name of an area opens. */
export const rootOf = (area: Area): string => (area === "work" ? "/" : `/${area}`);

/** A name in every language of the page. The palette finds a page by any of them. */
export type Named = Readonly<Record<Language, string>>;

export interface PageProps {
  /** What stands in the address after the page: `/learn/change/ID` gives the page `/learn/change` the word `ID`. */
  readonly rest: readonly string[];
}

export interface PageEntry {
  readonly path: `/${string}`;
  readonly area: Area;
  readonly title: Named;
  readonly sign: Sign;
  /** How many words may follow the address of the page. Without a number there may be none. */
  readonly most?: 1 | 2;
  /** The commands of the terminal that show the same or do the same, by the name that the command line gives them. */
  readonly commands?: readonly string[];
  /** The code of a page is loaded when somebody opens it. */
  readonly load: () => Promise<{ readonly default: ComponentType<PageProps> }>;
}

/** What a `pages.ts` of an area or of an interface plugin exports. */
export interface PageFile {
  readonly pages: readonly PageEntry[];
}

export interface Found {
  readonly page: PageEntry;
  readonly rest: readonly string[];
}

/** The page of an address: the one with the longest name that fits. */
export function pageAt(path: string, pages: readonly PageEntry[]): Found | null {
  const parts = partsOf(path);
  let best: Found | null = null;
  for (const page of pages) {
    const own = partsOf(page.path);
    if (own.some((part, at) => part !== parts[at])) continue;
    const rest = parts.slice(own.length);
    if (rest.length > (page.most ?? 0)) continue;
    if (best === null || own.length > partsOf(best.page.path).length) best = { page, rest };
  }
  return best;
}
