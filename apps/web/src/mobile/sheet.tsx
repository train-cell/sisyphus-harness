/** A sheet over the whole screen, for what is too long for a card: the whole of a text, or the changes of a run. */
import { type ReactNode, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { useLive } from "./context.ts";

export function Sheet({
  title,
  onClose,
  children,
}: {
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const { words } = useLive();
  const id = useId();
  const close = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const opener = document.activeElement;
    const under = document.getElementById("phone");
    close.current?.focus();
    // What lies under the sheet does not move while somebody scrolls in it, and nobody comes to it by a finger, a key or a screen reader.
    document.documentElement.classList.add("has-sheet");
    under?.setAttribute("inert", "");
    return () => {
      document.documentElement.classList.remove("has-sheet");
      under?.removeAttribute("inert");
      // The focus goes back to the button that has opened it.
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);
  return createPortal(
    <section
      role="dialog"
      aria-modal="true"
      aria-labelledby={id}
      className="sheet"
      onKeyDown={(event) => {
        // The sheet is modal: Escape closes it, and Tab stays on its one control, so the focus never leaves the sheet.
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        } else if (event.key === "Tab") {
          event.preventDefault();
          close.current?.focus();
        }
      }}
    >
      <div className="sheet-head">
        <h3 id={id}>{title}</h3>
        <button type="button" ref={close} onClick={onClose}>
          {words.closeSheet}
        </button>
      </div>
      {children}
    </section>,
    document.body,
  );
}
