import type { PageEntry } from "../../app/page-entry.ts";

export const pages: readonly PageEntry[] = [
  {
    path: "/learn/memory",
    area: "learn",
    title: { en: "Memory", el: "Μνήμη" },
    sign: "text",
    load: () => import("./explorer.tsx"),
  },
  {
    path: "/learn/memory/inbox",
    area: "learn",
    title: { en: "Inbox", el: "Εισερχόμενα" },
    sign: "ask",
    load: () => import("./inbox.tsx"),
  },
];
