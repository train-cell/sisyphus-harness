/** The formatters of the person (`config/formatters.json`, plan §7.2) in a whole run: the program, the kernel and the files are the real ones, the
 * model is played. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { says, text } from "../../runtime/test/support/replay.ts";
import { FORMATTERS_FILE, formattersIn } from "../src/work/formatters.ts";
import { Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(() => shop.close());

const names = (commands: unknown) => {
  mkdirSync(join(shop.at.home, "config"), { recursive: true });
  writeFileSync(join(shop.at.home, FORMATTERS_FILE), JSON.stringify(commands), { mode: 0o600 });
};

describe("the formatters of the person", () => {
  it("work after an edit of the model, ask as every command does, and one undo takes both back", async () => {
    await shop.scene([writes("notes.txt", "\tone\n"), says(text("Έτοιμο."))]);
    writeFileSync(shop.inProject("tidy.pl"), "while (<STDIN>) { s/^\\t/  /; print; }\n");
    names({ ".TXT": "perl tidy.pl" });
    const going = shop.cli([
      "run",
      "Γράψε",
      "-m",
      "accept-edits",
      "--no-check",
      "--wait-minutes",
      "5",
      "--json",
    ]);
    const code = await shop.questionCode();
    const asked = await shop.cli(["approve", code, "--yes"]);
    expect(asked.screen).toContain("perl tidy.pl < 'notes.txt'");
    const done = await going;
    expect(done.exit, done.err).toBe(0);
    expect(readFileSync(shop.inProject("notes.txt"), "utf8")).toBe("  one\n");

    const back = await shop.cli(["rewind", "last", "--yes"]);
    expect(back.exit, back.screen).toBe(0);
    expect(() => readFileSync(shop.inProject("notes.txt"))).toThrow("ENOENT");
  });

  it("are refused with a reason when a command could not do it", async () => {
    for (const [commands, why] of [
      [{ ts: "prettier" }, "no end of a name"],
      [{ ".ts": "" }, "stands no command"],
      [{ ".ts": 3 }, "stands no command"],
      [{ ".ts": "a | b" }, "one command alone"],
      [{ ".ts": "a\nb" }, "one command alone"],
      [{ ".ts": "prettier --stdin-filepath '{file}'" }, "without quotes"],
      [{ ".ts": "prettier --write {file}" }, "writes into the file"],
      [{ ".go": "gofmt -w" }, "writes into the file"],
      [["prettier"], "one object"],
    ] as const) {
      names(commands);
      await expect(formattersIn(shop.at.home), JSON.stringify(commands)).rejects.toThrow(why);
    }
    names({
      ".sh": "shfmt -i 2 --filename {file}",
      ".PY": " ruff format --stdin-filename {file} - ",
    });
    expect(await formattersIn(shop.at.home)).toEqual({
      ".sh": "shfmt -i 2 --filename {file}",
      ".py": "ruff format --stdin-filename {file} -",
    });
  });
});
