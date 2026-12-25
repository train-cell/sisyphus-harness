import type { PageEntry } from "../../app/page-entry.ts";

export const pages: readonly PageEntry[] = [
  {
    path: "/",
    area: "work",
    title: { en: "Overview", el: "Επισκόπηση" },
    sign: "work",
    commands: ["run", "watch"],
    load: () => import("./start.tsx"),
  },
  {
    path: "/work/split",
    area: "work",
    title: { en: "Side by side", el: "Δίπλα δίπλα" },
    sign: "side",
    load: () => import("./split.tsx"),
  },
  {
    path: "/work/files",
    area: "work",
    title: { en: "Files", el: "Αρχεία" },
    sign: "files",
    most: 1,
    load: () => import("./files.tsx"),
  },
];
