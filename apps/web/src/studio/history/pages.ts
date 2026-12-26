import type { PageEntry } from "../../app/page-entry.ts";

export const pages: readonly PageEntry[] = [
  {
    path: "/history",
    area: "history",
    title: { en: "History", el: "Ιστορικό" },
    sign: "history",
    commands: ["inspect", "fork"],
    load: () => import("./history.tsx"),
  },
  {
    path: "/history/trace",
    area: "history",
    title: { en: "Waterfall", el: "Καταρράκτης" },
    sign: "history",
    most: 1,
    load: () => import("./waterfall.tsx"),
  },
];
