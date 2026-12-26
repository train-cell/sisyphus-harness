import type { PageEntry } from "../../app/page-entry.ts";

/** Every page about what the harness changes in itself. A page that is not built yet says so (`not-built.tsx`). */
export const pages: readonly PageEntry[] = [
  {
    path: "/learn",
    area: "learn",
    title: { en: "What changed", el: "Τι άλλαξε" },
    sign: "learn",
    commands: ["undo"],
    load: () => import("./changes.tsx"),
  },
  {
    path: "/learn/approve",
    area: "learn",
    title: { en: "To approve", el: "Για έγκριση" },
    sign: "ask",
    commands: ["evolve", "evolve approve", "evolve reject"],
    load: () => import("./approve.tsx"),
  },
  {
    path: "/learn/change",
    area: "learn",
    title: { en: "Before and after", el: "Πριν και μετά" },
    sign: "side",
    commands: ["evolve show"],
    most: 1,
    load: () => import("./change.tsx"),
  },
  {
    path: "/learn/refused",
    area: "learn",
    title: { en: "Refused", el: "Όσες απορρίφθηκαν" },
    sign: "cross",
    load: () => import("./refused.tsx"),
  },
  {
    path: "/learn/gaps",
    area: "learn",
    title: { en: "What was missing", el: "Τι έλειψε" },
    sign: "find",
    load: () => import("./gaps.tsx"),
  },
  {
    path: "/learn/ideas",
    area: "learn",
    title: { en: "Ideas from outside", el: "Ιδέες από έξω" },
    sign: "outside",
    load: () => import("./ideas.tsx"),
  },
  {
    path: "/learn/money",
    area: "learn",
    title: { en: "Cost and gain", el: "Κόστος και όφελος" },
    sign: "clock",
    load: () => import("./money.tsx"),
  },
  {
    path: "/learn/parts",
    area: "learn",
    title: { en: "Plugins in use", el: "Πρόσθετα σε χρήση" },
    sign: "files",
    load: () => import("./parts.tsx"),
  },
  {
    path: "/learn/safety",
    area: "learn",
    title: { en: "Safety and limits", el: "Ασφάλεια και όρια" },
    sign: "stop",
    commands: ["restore", "evolve on", "evolve off", "evolve auto", "evolve release"],
    load: () => import("./safety.tsx"),
  },
];
