/** The few signs of the page. A sign never stands alone: words next to it, or the name of its button, say the same. */
import type { JSX } from "react";

const SHAPES = {
  check: <path d="m3 8.5 3.2 3.2L13 4.8" />,
  cross: <path d="m4 4 8 8M12 4l-8 8" />,
  ask: (
    <>
      <circle cx="8" cy="8" r="6.2" />
      <path d="M6.2 6.3a1.9 1.9 0 1 1 2.6 1.9c-.6.3-.8.6-.8 1.2M8 11.4v.1" />
    </>
  ),
  warn: (
    <>
      <path d="M8 2.2 14.4 13H1.6z" />
      <path d="M8 6.4v3M8 11.2v.1" />
    </>
  ),
  clock: (
    <>
      <circle cx="8" cy="8" r="6.2" />
      <path d="M8 4.6V8l2.3 1.6" />
    </>
  ),
  dot: <circle cx="8" cy="8" r="3" fill="currentColor" />,
  skip: <path d="M3 8h10" />,
  stop: <rect x="4" y="4" width="8" height="8" rx="1" fill="currentColor" />,
  pause: <path d="M5.8 4v8M10.2 4v8" />,
  down: <path d="M8 3v9.5M4 8.8l4 3.9 4-3.9" />,
  open: <path d="m6 4 4 4-4 4" />,
  outside: <path d="M6.5 3.5H3.5v9h9v-3M9 3.5h3.5V7M12.2 3.8 7.5 8.5" />,
  command: <path d="m3 4.5 3.5 3.5L3 11.5M8 12h5" />,
  text: <path d="M3 4.5h10M3 8h10M3 11.5h6" />,
  person: (
    <>
      <circle cx="8" cy="5.3" r="2.6" />
      <path d="M2.8 13.4c.6-2.7 2.6-4 5.2-4s4.6 1.3 5.2 4" />
    </>
  ),
  files: <path d="M4 2.5h5l3 3v8H4zM9 2.5v3h3M6 8.5h4M6 11h4" />,
  copy: <path d="M5.5 5.5h7.5v7.5H5.5zM10.5 5.5V3H3v7.5h2.5" />,
  again: <path d="M12.8 6.3A5.2 5.2 0 1 0 13 9.5M13 3v3.5H9.5" />,
  sun: (
    <>
      <circle cx="8" cy="8" r="2.7" />
      <path d="M8 1.7v1.5M8 12.8v1.5M1.7 8h1.5M12.8 8h1.5M3.5 3.5l1.1 1.1M11.4 11.4l1.1 1.1M12.5 3.5l-1.1 1.1M4.6 11.4l-1.1 1.1" />
    </>
  ),
  moon: <path d="M13.2 9.7A5.7 5.7 0 0 1 6.3 2.8a5.7 5.7 0 1 0 6.9 6.9z" />,
  /** The boulder on its slope: the sign of the product. */
  boulder: (
    <>
      <circle cx="9.2" cy="6" r="3.3" fill="currentColor" />
      <path d="M1.5 14.3 14.5 8.3" />
    </>
  ),
} as const satisfies Record<string, JSX.Element>;

export type Sign = keyof typeof SHAPES;

export function Icon({ sign, className = "" }: { sign: Sign; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className={`size-[1.1em] shrink-0 ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {SHAPES[sign]}
    </svg>
  );
}
