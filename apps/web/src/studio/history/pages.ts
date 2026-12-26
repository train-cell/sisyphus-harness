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
];
