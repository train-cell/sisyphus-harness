/** What the page looks like, and nothing about any run (plan H13: the store of the layout owns only this). */
import { create } from "zustand";

type Theme = "dark" | "light";
export type Language = "en" | "el";
export type Panel = "activity" | "changes" | "checks" | "details";

interface Layout {
  readonly theme: Theme;
  readonly language: Language;
  readonly panel: Panel;
  /** Whether the pages at the side stand there with their names, or only with their signs. Null: the page decides by the window. */
  readonly rail: "open" | "closed" | null;
  /** Changes in one column, or the old and the new lines beside each other. */
  readonly diff: "unified" | "split";
  /** The changes of a run by their names, or first what other files use. */
  readonly order: "name" | "weight";
  readonly set: (next: Partial<Omit<Layout, "set">>) => void;
}

const KEPT = "layout";

/** The browser can refuse to keep anything. Then the choice holds until the page is closed. */
function kept(): {
  theme?: unknown;
  language?: unknown;
  rail?: unknown;
  diff?: unknown;
  order?: unknown;
} {
  try {
    return (JSON.parse(localStorage.getItem(KEPT) ?? "{}") ?? {}) as object;
  } catch {
    // intentionally ignored: without a kept choice the page begins with the usual one
    return {};
  }
}

function keep({ theme, language, rail, diff, order }: Omit<Layout, "set" | "panel">): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.lang = language;
  try {
    localStorage.setItem(KEPT, JSON.stringify({ theme, language, rail, diff, order }));
  } catch {
    // intentionally ignored: the choice holds for this page, and only the next one does not know it
  }
}

const { theme, language, rail, diff, order } = kept();

export const useLayout = create<Layout>()((set, get) => ({
  theme: theme === "light" ? "light" : "dark",
  language:
    language === "el" || language === "en"
      ? language
      : navigator.language.toLowerCase().startsWith("el")
        ? "el"
        : "en",
  panel: "activity",
  rail: rail === "open" || rail === "closed" ? rail : null,
  diff: diff === "split" ? "split" : "unified",
  order: order === "weight" ? "weight" : "name",
  set: (next) => {
    set(next);
    keep(get());
  },
}));

keep(useLayout.getState());
