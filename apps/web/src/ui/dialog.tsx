/** A window over the page. The browser's own: it holds the focus, closes with Escape, and gives the focus back to what opened it. */
import { type ReactNode, useEffect, useId, useRef } from "react";

export function Dialog({
  isOpen,
  onClose,
  title,
  children,
  isSide = false,
}: {
  isOpen: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  /** It comes from the side and has the whole height, for a menu or for something to read beside the page. */
  isSide?: boolean;
}) {
  const place = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = place.current;
    if (dialog === null || dialog.open === isOpen) return;
    if (isOpen) dialog.showModal();
    else dialog.close();
  }, [isOpen]);
  const shape = isSide
    ? "m-0 h-dvh max-h-dvh w-[min(24rem,calc(100vw-3rem))] border-e"
    : "m-auto max-h-[calc(100dvh-2rem)] w-[min(34rem,calc(100vw-2rem))] rounded-lg border";
  return (
    <dialog
      ref={place}
      aria-labelledby={id}
      onClose={onClose}
      className={`${shape} overflow-y-auto border-strong bg-surface p-5 text-primary backdrop:bg-canvas/80 sm:p-6`}
    >
      {/* What is closed is not there, so nothing in it works on unseen, and it begins anew each time. */}
      {isOpen && (
        <div className="space-y-4">
          <h2 id={id} className="text-lg font-semibold">
            {title}
          </h2>
          {children}
        </div>
      )}
    </dialog>
  );
}
