/** What the page looks like, and nothing about any run (plan H13: the store of the layout owns only this). */
import { create } from "zustand";

export type Theme = "dark" | "light";
export type Language = "en" | "el";
export type Panel = "activity" | "changes" | "checks" | "details";

interface Layout {
  readonly theme: Theme;
  readonly language: Language;
  readonly panel: Panel;
  readonly set: (next: Partial<Pick<Layout, "theme" | "language" | "panel">>) => void;
}

const KEPT = "layout";

/** The browser can refuse to keep anything. Then the choice holds until the page is closed. */
function kept(): { theme?: unknown; language?: unknown } {
  try {
    return (JSON.parse(localStorage.getItem(KEPT) ?? "{}") ?? {}) as object;
  } catch {
    // intentionally ignored: without a kept choice the page begins with the usual one
    return {};
  }
}

function keep({ theme, language }: Pick<Layout, "theme" | "language">): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.lang = language;
  try {
    localStorage.setItem(KEPT, JSON.stringify({ theme, language }));
  } catch {
    // intentionally ignored: the choice holds for this page, and only the next one does not know it
  }
}

const { theme, language } = kept();

export const useLayout = create<Layout>()((set, get) => ({
  theme: theme === "light" ? "light" : "dark",
  language:
    language === "el" || language === "en"
      ? language
      : navigator.language.toLowerCase().startsWith("el")
        ? "el"
        : "en",
  panel: "activity",
  set: (next) => {
    set(next);
    keep(get());
  },
}));

keep(useLayout.getState());
