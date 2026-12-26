import type { PageEntry } from "../../../../src/app/page-entry.ts";

/** stands in: the pages of a plugin that somebody has written and merged. The real page is built with it. */
export const pages: readonly PageEntry[] = [
  {
    path: "/organs/weather",
    area: "learn",
    title: { en: "Weather", el: "Καιρός" },
    sign: "sun",
    most: 1,
    load: () => import("./weather.tsx"),
  },
];
