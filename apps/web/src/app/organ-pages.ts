/** Which pages an interface plugin may bring, and where they stand. */
import type { PageEntry, PageFile } from "./page-entry.ts";

export interface UiOrgan {
  readonly id: string;
  readonly pages: readonly PageEntry[];
}

type Files = Readonly<Record<string, PageFile>>;

const PLACE = /\/organs\/([a-z0-9][a-z0-9._-]{0,127})\/pages\.ts$/;

/** The plugins in these files. A page of a plugin stands below `/organs/<ID>`, so that it can never take the place of one of ours. */
export function organsIn(files: Files): readonly UiOrgan[] {
  return Object.entries(files).map(([file, { pages }]) => {
    const id = PLACE.exec(file)?.[1];
    if (id === undefined) throw new Error(`${file} is no place for an interface plugin`);
    const root = `/organs/${id}`;
    const wrong = pages.find(({ path }) => path !== root && !path.startsWith(`${root}/`));
    if (wrong !== undefined)
      throw new Error(`the plugin ${id} wants the address ${wrong.path}, and its own is ${root}`);
    return { id, pages };
  });
}

/** Our pages, and after them those of the plugins. */
export const pagesWith = (
  ours: readonly PageEntry[],
  organs: readonly UiOrgan[],
): readonly PageEntry[] => [...ours, ...organs.flatMap(({ pages }) => pages)];
