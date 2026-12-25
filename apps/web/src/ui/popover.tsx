/** A small box that opens beside its button. The browser's own: it closes with Escape, or when somebody presses beside it. */
import { type ReactNode, useId } from "react";
import { Icon, type Sign } from "./icons.tsx";

export function Popover({
  label,
  sign,
  isIconOnly = false,
  children,
}: {
  label: string;
  sign: Sign;
  /** The words are still there for whoever hears the page, and as a hint for the pointer. */
  isIconOnly?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <span className="relative inline-flex">
      <button
        type="button"
        popoverTarget={id}
        title={isIconOnly ? label : undefined}
        className="inline-flex min-h-9 min-w-9 items-center justify-center gap-2 rounded-md px-2.5 text-sm text-secondary hover:bg-elevated hover:text-primary"
      >
        <Icon sign={sign} />
        <span className={isIconOnly ? "sr-only" : ""}>{label}</span>
      </button>
      <div
        id={id}
        popover="auto"
        className="beside-its-button m-0 w-max max-w-[calc(100vw-1rem)] rounded-lg border border-strong bg-surface p-2 text-primary shadow-lg"
      >
        {children}
      </div>
    </span>
  );
}
