/** The pictures in everything that was written to a terminal, for both ways of drawing, as the files that the terminal gets. */
const ESC = "\u001b";
const TO_KITTY = new RegExp(
  `${ESC}_Ga=T[^;]*;([^${ESC}]*)${ESC}\\\\((?:${ESC}_Gm=[01];[^${ESC}]*${ESC}\\\\)*)`,
  "gu",
);
const NEXT_PIECE = new RegExp(`${ESC}_Gm=[01];|${ESC}\\\\`, "gu");
const TO_ITERM = new RegExp(`${ESC}\\]1337;File=([^:]*):([^\u0007]*)\u0007`, "gu");

export const kittyFiles = (raw: string): Buffer[] =>
  [...raw.matchAll(TO_KITTY)].map(([, first = "", more = ""]) =>
    Buffer.from(first + more.replaceAll(NEXT_PIECE, ""), "base64"),
  );
/** One for each strip, with what was said about it. */
export const itermFiles = (raw: string): { readonly how: string; readonly file: Buffer }[] =>
  [...raw.matchAll(TO_ITERM)].map(([, how = "", data = ""]) => ({
    how,
    file: Buffer.from(data, "base64"),
  }));
