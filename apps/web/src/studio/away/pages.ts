import type { PageEntry } from "../../app/page-entry.ts";

export const pages: readonly PageEntry[] = [
  {
    path: "/settings/away",
    area: "settings",
    title: { en: "Away mode", el: "Λειτουργία απουσίας" },
    sign: "moon",
    load: () => import("./away.tsx"),
  },
];
