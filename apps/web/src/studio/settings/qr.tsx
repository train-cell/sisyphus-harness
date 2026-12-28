/**
 * The picture of a paired phone's way in (plan Appendix C "One-time QR pairing"): the address of the phone page and the four words behind its
 * `#`, which a browser sends to nobody. Whoever reads it with a camera has the same two minutes and the same one use as whoever types the words.
 */
import qrcode from "qrcode-generator";

/** The light border that a camera needs, in modules. */
const QUIET = 4;

export const pairingAddress = (address: string, words: string): string =>
  `${address}#${words.trim().split(/\s+/).join("-")}`;

/** Black on white in both themes, because a camera reads nothing else for certain. */
export function PairingPicture({ text, label }: { text: string; label: string }) {
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  const modules = code.getModuleCount();
  const side = modules + 2 * QUIET;
  let path = "";
  for (let row = 0; row < modules; row += 1)
    for (let column = 0; column < modules; column += 1)
      if (code.isDark(row, column)) path += `M${column + QUIET} ${row + QUIET}h1v1h-1z`;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${side} ${side}`}
      shapeRendering="crispEdges"
      className="w-56 max-w-full rounded-md"
    >
      <rect width={side} height={side} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
