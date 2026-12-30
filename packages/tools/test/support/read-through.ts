/**
 * Reads texts in a program of its own. A reading that never ends holds up everything in its program, the limit of a test too, so here it is ended
 * from outside, and it says at which text it stood.
 */
import { spawnSync } from "node:child_process";

const LIMIT_MS = 30_000;

/** `reader`: an exported function of the file that takes one text. Null: every text was read to its end. */
export function firstUnread(
  file: "core/git-commit.ts" | "run/network.ts",
  reader: string,
  texts: readonly string[],
): string | null {
  const { href } = new URL(`../../src/${file}`, import.meta.url);
  const script = `
    import { readFileSync, writeSync } from "node:fs";
    import * as read from ${JSON.stringify(href)};
    const one = ${reader};
    for (const text of JSON.parse(readFileSync(0, "utf8"))) {
      one(text);
      writeSync(1, ".");
    }`;
  const { status, signal, stdout, stderr } = spawnSync(
    process.execPath,
    // A word that grows without an end ends the program before the computer feels it.
    ["--max-old-space-size=256", "--input-type=module", "--eval", script],
    { input: JSON.stringify(texts), encoding: "utf8", timeout: LIMIT_MS },
  );
  if (status === 0 && stdout.length === texts.length) return null;
  const text = JSON.stringify(texts[stdout.length] ?? null);
  return `${text} after ${stdout.length} others (${signal ?? `exit ${status}`})\n${stderr}`;
}

/** Texts out of the given pieces, the same ones each time. */
export function mixedTexts(count: number, pieces: readonly string[]): string[] {
  let seed = 1;
  const next = (below: number): number => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % below;
  };
  return Array.from({ length: count }, () =>
    Array.from({ length: 1 + next(14) }, () => pieces[next(pieces.length)] ?? "").join(""),
  );
}

/** What a shell reads in more than one way, and the form in which models give long words. */
export const ODD: readonly string[] = [
  ...["'", '"', "\\", "$(", ")", "<<", "<<-E", "E", "|", "||", "&&", "&", ";", "\n", " ", "\t"],
  ...["\r", "`", "#", "{", "}", "!", ">", "2>&1", "$x", "a", "0", "\u0001", "λ"],
  ...[`"$(cat <<'E'\nx\nE\n)"`, `"$(cat <<"E"\n'"\\\nE\n)"`, "git add a", "git commit -m "],
];
