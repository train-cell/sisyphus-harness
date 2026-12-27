/**
 * The pairing code, drawn as text for the owner's terminal (plan §13: "by QR code or phone passkey"). Two rows of modules share one line, with
 * half blocks, and the quiet zone is kept around the code. The dark modules are black ink on white paper, so the code reads the same in a dark
 * terminal. The code is made by the QR package (`qrcode-generator`, MIT), and read back here only to check the drawing.
 */
import qrcode from "qrcode-generator";
import { GatewayError } from "../core/errors.ts";

/** The light border around the code, in modules, on each side: a reader needs it. */
export const QUIET_ZONE = 4;

/** The ink and the paper of every line: black and white, set by the drawing itself and reset at its end. */
const INK = "\x1b[38;5;16m";
const PAPER = "\x1b[48;5;231m";
const RESET = "\x1b[0m";

/** The lines of one code and the columns that a line takes: a terminal narrower than that cannot show it. */
export interface QrDrawing {
  readonly lines: readonly string[];
  readonly columns: number;
}

/**
 * The drawing of a text: each line holds two rows of modules, the upper one as the ink of the half block above and the lower one as its
 * paper, or the other way round. A row that is past the code is paper.
 */
export function qrDrawingOf(text: string): QrDrawing {
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  const modules = code.getModuleCount();
  const size = modules + 2 * QUIET_ZONE;
  const dark = (row: number, col: number): boolean => {
    const r = row - QUIET_ZONE;
    const c = col - QUIET_ZONE;
    return r >= 0 && c >= 0 && r < modules && c < modules && code.isDark(r, c);
  };
  const lines: string[] = [];
  for (let row = 0; row < size; row += 2) {
    let line = `${INK}${PAPER}`;
    for (let col = 0; col < size; col += 1) {
      const upper = dark(row, col);
      const lower = dark(row + 1, col);
      line += upper ? (lower ? "█" : "▀") : lower ? "▄" : " ";
    }
    lines.push(`${line}${RESET}`);
  }
  return { lines, columns: size };
}

/**
 * Reads a drawing back into the matrix of its modules, two rows for each line: `true` is a dark module. Only what `qrDrawingOf` writes is read;
 * anything else is refused.
 */
export function matrixOf(lines: readonly string[]): boolean[][] {
  const rows: boolean[][] = [];
  for (const line of lines) {
    // The three colour codes that the drawing writes are taken out; any other escape sign is refused below, as it is not a module.
    const bare = line.split(INK).join("").split(PAPER).join("").split(RESET).join("");
    const signs = [...bare];
    const upper: boolean[] = [];
    const lower: boolean[] = [];
    for (const sign of signs) {
      if (sign === "█") {
        upper.push(true);
        lower.push(true);
      } else if (sign === "▀") {
        upper.push(true);
        lower.push(false);
      } else if (sign === "▄") {
        upper.push(false);
        lower.push(true);
      } else if (sign === " ") {
        upper.push(false);
        lower.push(false);
      } else throw new GatewayError("ERR_QR_DRAWING", "the text is not a drawing of a code");
    }
    rows.push(upper, lower);
  }
  return rows;
}

/**
 * The text that puts `lines` on the terminal in place of a drawing of `previousLines` lines: the cursor goes up over the old drawing and clears
 * it, so that one code is on the screen at a time. Nothing is cleared when there was no drawing.
 */
export function replacementOf(previousLines: number, lines: readonly string[]): string {
  const clear = previousLines > 0 ? `\x1b[${previousLines}A\x1b[J` : "";
  return `${clear}${lines.map((line) => `${line}\n`).join("")}`;
}
