import type { PageEntry } from "../../../../src/app/page-entry.ts";

/** stands in: the pages of a plugin that somebody has written and merged. The real page is built with it. */
export const pages: readonly PageEntry[] = [
  {
    path: "/organs/wrong",
    area: "learn",
    title: { en: "Broken plugin", el: "Χαλασμένο πρόσθετο" },
    sign: "warn",
    load: () => import("./broken.tsx"),
  },
];
