/**
 * The pages of the Studio (plan H13). Each area has a file `pages.ts` of its own that lists what is built, and this file only collects
 * them. So a page that is not built stands in no menu, and two people who build two areas never change the same file.
 */
import { AREAS, type PageEntry, type PageFile, rootOf } from "./page-entry.ts";

const files = import.meta.glob<PageFile>("../studio/*/pages.ts", { eager: true });

/** Lower stands first. An area can have pages in more than one folder, and the page with its own address leads it whatever the folders are called. */
const placeOf = ({ area, path }: PageEntry): number =>
  AREAS.indexOf(area) * 2 + (path === rootOf(area) ? 0 : 1);

/** All pages, area by area, and first in each the page that its name opens. The others have the order of their file. */
export const PAGES: readonly PageEntry[] = Object.values(files)
  .flatMap(({ pages }) => pages)
  .sort((a, b) => placeOf(a) - placeOf(b));
