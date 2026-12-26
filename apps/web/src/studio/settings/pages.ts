import type { PageEntry } from "../../app/page-entry.ts";

export const pages: readonly PageEntry[] = [
  {
    path: "/settings",
    area: "settings",
    title: { en: "Settings", el: "Ρυθμίσεις" },
    sign: "settings",
    load: () => import("./overview.tsx"),
  },
  {
    path: "/settings/logs",
    area: "settings",
    title: { en: "Logs", el: "Καταγραφές" },
    sign: "settings",
    load: () => import("./logs.tsx"),
  },
  {
    path: "/settings/files",
    area: "settings",
    title: { en: "Files", el: "Αρχεία" },
    sign: "settings",
    load: () => import("./files.tsx"),
  },
  {
    path: "/settings/context",
    area: "settings",
    title: { en: "Context and tokenizer", el: "Πλαίσιο και μετρητής" },
    sign: "settings",
    load: () => import("./context.tsx"),
  },
  {
    path: "/settings/hooks",
    area: "settings",
    title: { en: "Hooks", el: "Έλεγχοι (hooks)" },
    sign: "settings",
    load: () => import("./hooks.tsx"),
  },
  {
    path: "/settings/skills",
    area: "settings",
    title: { en: "Skills", el: "Δεξιότητες" },
    sign: "settings",
    load: () => import("./skills.tsx"),
  },
  {
    path: "/settings/models",
    area: "settings",
    title: { en: "Models and keys", el: "Μοντέλα και κλειδιά" },
    sign: "settings",
    load: () => import("./models.tsx"),
  },
  {
    path: "/settings/profiles",
    area: "settings",
    title: { en: "Profiles", el: "Προφίλ" },
    sign: "settings",
    load: () => import("./profiles.tsx"),
  },
  {
    path: "/settings/diagnosis",
    area: "settings",
    title: { en: "Diagnosis", el: "Διάγνωση" },
    sign: "settings",
    load: () => import("./diagnosis.tsx"),
  },
  {
    path: "/settings/tools",
    area: "settings",
    title: { en: "Tool servers", el: "Διακομιστές εργαλείων" },
    sign: "settings",
    load: () => import("./tools.tsx"),
  },
];
