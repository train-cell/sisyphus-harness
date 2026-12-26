import type { PageEntry } from "../../app/page-entry.ts";

export const pages: readonly PageEntry[] = [
  {
    path: "/learn/first",
    area: "learn",
    title: { en: "First steps", el: "Πρώτα βήματα" },
    sign: "learn",
    load: () => import("./first.tsx"),
  },
];
