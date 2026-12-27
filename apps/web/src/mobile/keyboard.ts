/**
 * The keyboard of the phone never covers the field in which somebody writes (plan H15). A phone lays its keyboard over the page, and says so
 * only through `visualViewport`: the page then gives that room away at its end, and brings the field into what is left.
 */
import { useEffect } from "react";

/** Less than this is no keyboard: the bars of a browser come and go while somebody scrolls. */
const KEYBOARD_PX = 120;

const isField = (one: Element | null): one is HTMLElement =>
  one instanceof HTMLInputElement || one instanceof HTMLTextAreaElement;

export function useKeyboardRoom(): void {
  useEffect(() => {
    const seen = window.visualViewport;
    if (seen === null) return;
    const root = document.documentElement;
    let was = 0;
    const look = (): void => {
      const covered = Math.max(0, window.innerHeight - seen.height - seen.offsetTop);
      // A page that is made larger with two fingers is no keyboard.
      const room = covered >= KEYBOARD_PX && seen.scale <= 1.01 ? Math.round(covered) : 0;
      if (room === was) return;
      was = room;
      root.style.setProperty("--keyboard", `${room}px`);
      root.classList.toggle("has-keyboard", room > 0);
      if (room > 0 && isField(document.activeElement))
        document.activeElement.scrollIntoView({ block: "center" });
    };
    seen.addEventListener("resize", look);
    seen.addEventListener("scroll", look);
    look();
    return () => {
      seen.removeEventListener("resize", look);
      seen.removeEventListener("scroll", look);
      root.style.removeProperty("--keyboard");
      root.classList.remove("has-keyboard");
    };
  }, []);
}
