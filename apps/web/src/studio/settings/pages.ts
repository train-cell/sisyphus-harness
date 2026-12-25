import type { PageEntry } from "../../app/page-entry.ts";

export const pages: readonly PageEntry[] = [
  {
    path: "/settings",
    area: "settings",
    title: { en: "Settings", el: "Ρυθμίσεις" },
    sign: "settings",
    load: () => import("./overview.tsx"),
  },
];
