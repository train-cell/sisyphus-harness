/**
 * The pages of interface plugins (plan H3 `surface`, H15 "Studio modules"). Such a plugin is code inside of the page, so it is Ring 1: a person
 * reads it and merges it, as a folder `src/organs/<ID of the plugin>/` with a file `pages.ts` like that of an area. Nothing brings a plugin
 * into the page that is built already, and to take one away is to take its folder away.
 */
import { create } from "zustand";
import { organsIn, pagesWith, type UiOrgan } from "./organ-pages.ts";
import type { PageEntry, PageFile } from "./page-entry.ts";
import { PAGES } from "./pages.ts";

interface Registry {
  readonly organs: readonly UiOrgan[];
  /** Ours and theirs, as they stand at the side, in the palette and behind the addresses. */
  readonly pages: readonly PageEntry[];
}

export const useUiOrganRegistry = create<Registry>()(() => {
  const organs = organsIn(import.meta.glob<PageFile>("../organs/*/pages.ts", { eager: true }));
  return { organs, pages: pagesWith(PAGES, organs) };
});

export const useStudioPages = (): readonly PageEntry[] => useUiOrganRegistry(({ pages }) => pages);
