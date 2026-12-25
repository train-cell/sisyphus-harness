/** The keys of the page. Each stands beside its name where it can be seen, and all of them have a second key, so no letter does anything alone. */
import { useEffect } from "react";
import { go } from "../ui/address.ts";
import { AREAS } from "./page-entry.ts";
import { PAGES } from "./pages.ts";

/** The browser says on which kind of computer it runs. Both keys work everywhere, and only the shown one differs. */
const isMac = /mac|iphone|ipad/i.test(navigator.userAgent);

export const FIND = isMac
  ? { shown: "⌘K", spoken: "Meta+K" }
  : { shown: "Ctrl K", spoken: "Control+K" };

export const keysOf = (number: number) => ({
  shown: isMac ? `⌥${number}` : `Alt ${number}`,
  spoken: `Alt+${number}`,
});

export function useShortcuts(onFind: () => void): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || event.isComposing) return;
      // The place of the key counts and not its letter: on a Greek keyboard the same key gives another one.
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.code === "KeyK") {
        event.preventDefault();
        onFind();
        return;
      }
      // A window over the page is answered first.
      if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      if (document.querySelector("dialog[open]") !== null) return;
      const area = AREAS[Number(/^Digit([1-9])$/.exec(event.code)?.[1] ?? 0) - 1];
      const page = PAGES.find((one) => one.area === area);
      if (page === undefined) return;
      event.preventDefault();
      go(page.path);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onFind]);
}
