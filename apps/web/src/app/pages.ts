/**
 * The pages of the Studio (plan H13). Each area has a file `pages.ts` of its own that lists what is built, and this file only collects
 * them. So a page that is not built stands in no menu, and two people who build two areas never change the same file.
 */
import { AREAS, type PageEntry, type PageFile } from "./page-entry.ts";

const files = import.meta.glob<PageFile>("../studio/*/pages.ts", { eager: true });

/** All pages, area by area. Inside of an area they have the order of its file. */
export const PAGES: readonly PageEntry[] = Object.values(files)
  .flatMap(({ pages }) => pages)
  .sort((a, b) => AREAS.indexOf(a.area) - AREAS.indexOf(b.area));
