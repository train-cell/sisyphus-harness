/** One line of code, with its colors when they are there. What nobody would see is written out in it already. */
import type { Pieces } from "./colors.ts";

export function Code({ text, pieces }: { text: string; pieces: Pieces | undefined }) {
  if (pieces === undefined) return text;
  return pieces.map(([part, look], at) =>
    look === "" ? (
      part
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: a part of a line has no name but its place
      <span key={at} className={look}>
        {part}
      </span>
    ),
  );
}
