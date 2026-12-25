/**
 * The code of a text as the QR package makes it, for the tests that read a drawing back into its matrix. The package is the outside maker:
 * the drawing of ours is what is checked against it. Usable by every test that reads a drawing, in any package.
 */
import qrcode from "qrcode-generator";

/** The light border around a code, in modules, on each side, as the drawing keeps it. */
export const QUIET = 4;

/** The size of the code with its quiet zone, and whether a module is dark (row and column count from the code's corner, without the border). */
export function codeOf(text: string): {
  size: number;
  dark: (row: number, col: number) => boolean;
} {
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  const modules = code.getModuleCount();
  return {
    size: modules + 2 * QUIET,
    // The quiet zone is light: only the modules of the code are asked for.
    dark: (row, col) => {
      const r = row - QUIET;
      const c = col - QUIET;
      return r >= 0 && c >= 0 && r < modules && c < modules && code.isDark(r, c);
    },
  };
}

/** The rows of the code of a text, as the drawing has them: two rows for each drawn line, with the rows past the code light. */
export function codeRowsOf(text: string): boolean[][] {
  const { size, dark } = codeOf(text);
  const rows: boolean[][] = [];
  for (let row = 0; row < Math.ceil(size / 2) * 2; row += 1) {
    const line: boolean[] = [];
    for (let col = 0; col < size; col += 1) line.push(row < size ? dark(row, col) : false);
    rows.push(line);
  }
  return rows;
}
