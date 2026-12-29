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
    path: "/history/run",
    area: "history",
    title: { en: "Turns of a run", el: "Γύροι της εκτέλεσης" },
    sign: "history",
    most: 1,
    load: () => import("./run.tsx"),
  },
  {
    path: "/history/trace",
    area: "history",
    title: { en: "Waterfall", el: "Καταρράκτης" },
    sign: "history",
    most: 1,
    load: () => import("./waterfall.tsx"),
  },
  {
    path: "/history/analytics",
    area: "history",
    title: { en: "Analytics", el: "Αναλυτικά" },
    sign: "history",
    most: 1,
    load: () => import("./analytics.tsx"),
  },
];
