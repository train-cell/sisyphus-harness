/** The few signs of the phone. A sign never stands alone: the words next to it say the same. */
import type { JSX } from "react";

const SHAPES = {
  chat: <path d="M2.5 3h11v7.5H7L4 13.2v-2.7H2.5z" />,
  voice: (
    <>
      <rect x="5.8" y="1.8" width="4.4" height="7.6" rx="2.2" />
      <path d="M3.4 7.6a4.6 4.6 0 0 0 9.2 0M8 12.2v2" />
    </>
  ),
  sound: (
    <path d="M2.5 6.2v3.6h2.4L8.2 13V3L4.9 6.2zM10.4 6a2.8 2.8 0 0 1 0 4M12.3 4.2a5.4 5.4 0 0 1 0 7.6" />
  ),
  approvals: (
    <>
      <circle cx="8" cy="8" r="6.2" />
      <path d="M6.2 6.3a1.9 1.9 0 1 1 2.6 1.9c-.6.3-.8.6-.8 1.2M8 11.4v.1" />
    </>
  ),
  status: <path d="M1.8 8.5h3l1.7-4.6 3 8.4 1.7-3.8h3" />,
  ok: <path d="m3 8.5 3.2 3.2L13 4.8" />,
  fail: <path d="m4 4 8 8M12 4l-8 8" />,
  warn: (
    <>
      <path d="M8 2.2 14.4 13H1.6z" />
      <path d="M8 6.4v3M8 11.2v.1" />
    </>
  ),
  wait: (
    <>
      <circle cx="8" cy="8" r="6.2" />
      <path d="M8 4.6V8l2.3 1.6" />
    </>
  ),
  picture: <path d="M2.5 3.5h11v9h-11zM2.5 10.8l3-3 2.6 2.6 1.9-1.9 3.5 3.3M10.6 6.2v.1" />,
  off: <path d="M3 8h10" />,
  open: <path d="m6 4 4 4-4 4" />,
} as const satisfies Record<string, JSX.Element>;

export type Sign = keyof typeof SHAPES;

export function Icon({ sign }: { readonly sign: Sign }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className="icon"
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

const TONES = { ok: "ok", warn: "warn", fail: "fail", wait: "note", off: "note" } as const;

/** A state in words, with its sign. The colour is only the third way in which it is said. */
export function State({
  sign,
  role,
  children,
}: {
  readonly sign: keyof typeof TONES;
  readonly role?: "status" | "alert";
  readonly children: string;
}) {
  return (
    <p className={`state ${TONES[sign]}`} role={role}>
      <Icon sign={sign} />
      <span>{children}</span>
    </p>
  );
}
