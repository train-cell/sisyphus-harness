/**
 * The kernel decides which text is the name of a job. The service says no early and in kinder words, and never where the kernel would say
 * yes, or the other way round.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CronService } from "../src/service.ts";
import { Lab, remind } from "./support/lab.ts";

let lab: Lab;
let service: CronService;
beforeAll(async () => {
  lab = await Lab.open("2026-12-23T09:30:00Z");
  service = await lab.service();
});
afterAll(() => lab.close());

const LONGEST = "ά".repeat(64);
/** What a person types, and the name that is kept, or null for a refusal. */
const NAMES: readonly (readonly [string, string | null])[] = [
  ["χάπια", "χάπια"],
  ["χάπια 2".normalize("NFD"), "χάπια 2"],
  ["  pills\u00a0", "pills"],
  ["σήμερα και today", "σήμερα και today"],
  [LONGEST.normalize("NFD"), LONGEST],
  ["οικογένεια 👨\u200d👩\u200d👧", "οικογένεια 👨\u200d👩\u200d👧"],
  ["می\u200cخواهم", "می\u200cخواهم"],
  ["", null],
  [" \u2003 ", null],
  ["ά".repeat(65), null],
  ["a\0b", null],
  ["\u001b[31mκόκκινο", null],
  ["two\nlines", null],
  ["end\n", null],
  ["\tstart", null],
  ["a\u0085b", null],
  ["a\u2028b", null],
  ["a\u202eb", null],
  ["a\u2067b", null],
  // What a copy from a web page brings along. Nobody sees it, so two names would look the same.
  ["\ufeffmark", null],
  ["χάπια\u200b", null],
  ["\u200b", null],
  ["ανα\u00adφορά", null],
  ["a\u200eb", null],
  ["a\u2060b", null],
  ["a\u{e0041}b", null],
];

describe("the name of a job", () => {
  it.each(NAMES)("%j has one verdict in the service and in the kernel", async (typed, kept) => {
    const wish = {
      name: typed,
      text: "κάθε μέρα στις 9",
      timezone: "Europe/Athens",
      does: remind("α"),
    };
    // The same rule, asked twice: the kernel itself, and then the service on the way to it.
    const direct = lab.job({ name: typed });
    if (kept === null) {
      await expect(direct).rejects.toMatchObject({ outcome: "answered" });
      expect(() => service.propose(wish)).toThrow(
        expect.objectContaining({ code: "ERR_CRON_NAME", path: "/name" }),
      );
      return;
    }
    expect((await direct).name).toBe(kept);
    const proposal = service.propose(wish);
    expect(proposal.job.name.normalize("NFC")).toBe(kept);
    // The name is taken now, however its letters are written.
    await expect(service.save(proposal)).rejects.toMatchObject({ code: "ERR_COMMAND_CONFLICT" });
  });
});
