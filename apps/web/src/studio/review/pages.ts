import type { PageEntry } from "../../app/page-entry.ts";

export const pages: readonly PageEntry[] = [
  {
    path: "/review",
    area: "review",
    title: { en: "Review", el: "Έγκριση" },
    sign: "ask",
    commands: ["review", "approve", "deny"],
    load: () => import("./review.tsx"),
  },
];
