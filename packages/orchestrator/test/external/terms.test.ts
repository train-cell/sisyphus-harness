/** The notice about the terms (plan §8.6): a day, public pages, and nothing that sounds like a promise. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NOT_YET, TERMS, TERMS_READ } from "../../src/external/terms.ts";
import { EXTERNAL_WORKERS } from "../../src/external/workers.ts";

describe("the sign-in of such a program", () => {
  it("is nowhere in our code: no place where it lies, no variable, no home folder", () => {
    const here = join(import.meta.dirname, "../../src/external");
    const cli = join(import.meta.dirname, "../../../cli/src");
    const files = [
      ...readdirSync(here).map((name) => join(here, name)),
      ...["external-file", "external-hands", "external-ready", "give"].map((name) =>
        join(cli, "team", `${name}.ts`),
      ),
      join(cli, "commands/external.ts"),
      join(cli, "show/external.ts"),
    ];
    expect(files.length).toBeGreaterThan(15);
    for (const file of files)
      expect(readFileSync(file, "utf8"), file).not.toMatch(
        /homedir|process\.env|\/\.claude|\/\.codex|auth\.json|credentials\.json|keychain|_API_KEY|AUTH_TOKEN/i,
      );
  });
});

describe("the notice about the terms", () => {
  it("has the day on which the pages were read, and pages of the maker itself", () => {
    expect(TERMS_READ).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(new Date(TERMS_READ).toISOString().slice(0, 10)).toBe(TERMS_READ);
    const makers = { claude: /(?:^|\.)claude\.com$/, codex: /(?:^|\.)(?:openai|chatgpt)\.com$/ };
    for (const name of EXTERNAL_WORKERS) {
      const { pages, says } = TERMS[name];
      expect(pages.length).toBeGreaterThan(1);
      for (const page of pages) expect(new URL(page).hostname).toMatch(makers[name]);
      expect(says.join(" ")).not.toMatch(/\b(?:allowed|legal|you may)\b/i);
    }
  });

  it("says what the program cannot do yet", () => {
    expect(NOT_YET).toMatch(/no network/);
    expect(NOT_YET).toMatch(/home folder/);
  });
});
