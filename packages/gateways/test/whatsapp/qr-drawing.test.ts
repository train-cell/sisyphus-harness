/**
 * The pairing code drawn as text, with half blocks, for the owner's terminal (seventh brief, point 3; plan §13: "by QR code or phone passkey").
 * A drawing reads back into the matrix that the QR package makes from the same text, for three texts: a short one, a typical one and one of the
 * longest length of the pairing (its shape is the library's: the link, two keys in base64, the reference, and the platform, joined by commas).
 * The texts are made here in that shape, and no part of the library is loaded.
 */
import qrcode from "qrcode-generator";
import { describe, expect, it } from "vitest";
import { matrixOf, QUIET_ZONE, qrDrawingOf, replacementOf } from "../../src/whatsapp/qr.ts";

/** A key of 32 bytes in base64: 44 characters, as the pairing gives them. */
const KEY = `${"a".repeat(43)}=`;
const LINK = "https://wa.me/settings/linked_devices#";
const SHORT = `${LINK}1@ref,${KEY},${KEY},${KEY},1`;
const TYPICAL = `${LINK}2@${"R".repeat(40)},${KEY},${KEY},${KEY},1`;
const LONGEST = `${LINK}${"9".repeat(100)}@ref,${KEY},${KEY},${KEY},1`;

/** The matrix of the QR package for a text: a dark module is true, and the quiet zone is light. */
function expectedOf(text: string): { size: number; dark: (row: number, col: number) => boolean } {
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
  return { size, dark };
}

describe("the pairing code, drawn as text", () => {
  it.each([
    ["a short text", SHORT],
    ["a typical text", TYPICAL],
    ["one of the longest texts of the pairing", LONGEST],
  ])("%s reads back into the matrix of the QR package, with the quiet zone light", (_, text) => {
    const { lines } = qrDrawingOf(text);
    const drawn = matrixOf(lines);
    const { size, dark } = expectedOf(text);
    // Two rows of modules are one line; a code with an odd size has a last row that is light.
    expect(drawn.length).toBe(lines.length * 2);
    for (let row = 0; row < drawn.length; row += 1)
      for (let col = 0; col < size; col += 1)
        expect(drawn[row]?.[col], `row ${row}, column ${col}`).toBe(
          row < size ? dark(row, col) : false,
        );
  });

  it("the drawing is black ink on white paper in every line, so it reads the same in a dark terminal", () => {
    const { lines, columns } = qrDrawingOf(TYPICAL);
    expect(columns).toBe(expectedOf(TYPICAL).size);
    for (const line of lines) {
      expect(line.startsWith("\x1b[38;5;16m\x1b[48;5;231m")).toBe(true);
      expect(line.endsWith("\x1b[0m")).toBe(true);
    }
  });

  it("the code needs its columns, so a narrower terminal can be told so before anything is shown", () => {
    expect(qrDrawingOf(LONGEST).columns).toBeGreaterThan(40);
    expect(qrDrawingOf(SHORT).columns).toBeLessThan(qrDrawingOf(LONGEST).columns);
  });

  it("a new code replaces the old one: the cursor goes up over the old drawing and clears it", () => {
    expect(replacementOf(3, ["x"])).toBe("\x1b[3A\x1b[Jx\n");
    expect(replacementOf(0, ["x"])).toBe("x\n");
  });

  it("a text that is not a drawing is refused", () => {
    expect(() => matrixOf(["abc"])).toThrow(/not a drawing/u);
  });
});
