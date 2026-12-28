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
  picture: <path d="M2.5 3.5h11v9h-11zM2.5 10.8l3-3 2.6 2.6 1.9-1.9 3.5 3.3M10.6 6.2v.1" />,
  copy: <path d="M5.5 5.5h7.5v7.5H5.5zM10.5 5.5V3H3v7.5h2.5" />,
  again: <path d="M12.8 6.3A5.2 5.2 0 1 0 13 9.5M13 3v3.5H9.5" />,
  sun: (
    <>
      <circle cx="8" cy="8" r="2.7" />
      <path d="M8 1.7v1.5M8 12.8v1.5M1.7 8h1.5M12.8 8h1.5M3.5 3.5l1.1 1.1M11.4 11.4l1.1 1.1M12.5 3.5l-1.1 1.1M4.6 11.4l-1.1 1.1" />
    </>
  ),
  moon: <path d="M13.2 9.7A5.7 5.7 0 0 1 6.3 2.8a5.7 5.7 0 1 0 6.9 6.9z" />,
  menu: <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />,
  /** The areas of the Studio. */
  work: <path d="M2.5 5.5h11v7.5h-11zM6 5.5V3.3h4v2.2M2.5 8.8h11" />,
  history: (
    <>
      <path d="M2.9 6.2A5.6 5.6 0 1 1 2.4 8.6M2.6 3v3.4H6" />
      <path d="M8 5.2V8l2 1.4" />
    </>
  ),
  learn: <path d="m2 12.5 4-4.6 3 2.6 4.8-6.4M10.4 4h3.5v3.5" />,
  settings: (
    <>
      <path d="M2.5 4.8h5.2M11.4 4.8h2.1M2.5 11.2h2.1M8.3 11.2h5.2" />
      <circle cx="9.5" cy="4.8" r="1.8" />
      <circle cx="6.4" cy="11.2" r="1.8" />
    </>
  ),
  find: (
    <>
      <circle cx="7" cy="7" r="4.4" />
      <path d="m10.4 10.4 3.2 3.2" />
    </>
  ),
  side: <path d="M2.5 3h11v10h-11zM6.3 3v10" />,
  sound: (
    <path d="M2.5 6.2v3.6h2.4L8.2 13V3L4.9 6.2zM10.4 6a2.8 2.8 0 0 1 0 4M12.3 4.2a5.4 5.4 0 0 1 0 7.6" />
  ),
  computer: <path d="M2.5 3.5h11v7.3h-11zM5.5 13h5M8 10.8V13" />,
  leave: <path d="M9.5 3H3.5v10h6M7 8h6.5M11.3 5.6 13.7 8l-2.4 2.4" />,
  words: (
    <path d="M2.3 4.2h6M5.3 2.8v1.4M7 4.2c-.7 2.6-2.3 4.3-4.6 5.3M3.6 6.2c.8 1.5 2 2.6 3.6 3.2M8.6 13.2l2.6-6.4 2.6 6.4M9.5 11.2h3.4" />
  ),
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
