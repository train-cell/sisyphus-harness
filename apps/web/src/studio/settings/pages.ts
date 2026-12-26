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
];
