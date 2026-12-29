/** `inspect RUN --turn N` shows what the model thought, as far as its provider tells it (plan H12, §7.3). The kernel, the run and the record are real; the model is played. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, replay, says, text } from "../../runtime/test/support/replay.ts";
import { bash, Workshop } from "./support/workshop.ts";
import { lastSpans } from "./trace/spans.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const thinks = (words: string) => ({ type: "thinking", text: words, delay_ms: 0 });
const HEAD = "What the model thought";

interface Seen {
  readonly thought: { readonly text: string; readonly closed: number } | null;
}
const turn = async (number: string, ...words: string[]) =>
  shop.cli(["inspect", "last", "--turn", number, ...words]);
const seen = async (number: string) => (await turn(number, "--json")).json() as Seen;

describe("the thinking of a model", () => {
  it("stands in the turn in which it was thought, above what the model had, and in no other one", async () => {
    const looks = bash("ls");
    await shop.scene([
      { ...looks, chunks: [thinks("Πρώτα κοιτάζω\nτον φάκελο."), ...looks.chunks] },
      says(text("Έτοιμο.")),
    ]);
    expect((await shop.cli(["run", "Τι υπάρχει εδώ;"])).exit).toBe(0);
    const { out } = await turn("1");
    expect(out).toContain(`${HEAD}, as its provider tells it\n  Πρώτα κοιτάζω\n  τον φάκελο.\n`);
    expect(out.indexOf(HEAD)).toBeLessThan(out.indexOf("What the model had"));
    expect((await turn("2")).out).not.toContain(HEAD);
    expect((await seen("1")).thought).toEqual({ text: "Πρώτα κοιτάζω\nτον φάκελο.", closed: 0 });
    expect((await seen("2")).thought).toBeNull();
  });

  it("belongs to its own run when the conversation goes on, and the run as a whole does not tell it", async () => {
    await shop.scene([says(thinks("Σκέψη του πρώτου."), text("Ένα."))]);
    expect((await shop.cli(["run", "Πες ένα"])).exit).toBe(0);
    await shop.modelSays([says(thinks("Σκέψη του δεύτερου."), text("Δύο."))]);
    expect((await shop.cli(["run", "Πες δύο", "--continue"])).exit).toBe(0);
    const { out } = await turn("1");
    expect(out).toContain("Σκέψη του δεύτερου.");
    expect(out).not.toContain("Σκέψη του πρώτου.");
    expect((await shop.cli(["inspect", "last"])).out).not.toContain("Σκέψη");
  });

  it("has no credential and no order to the terminal in it, and a long one says how much is left out", async () => {
    const key = ["ghp", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("_");
    const long = Array.from({ length: 60 }, (_, index) => `βήμα ${index + 1}`).join("\n");
    await shop.scene([says(thinks(`\u001b[31m${key}\n${long}`), text("Ναι."))]);
    expect((await shop.cli(["run", "Σκέψου πολύ"])).exit).toBe(0);
    const { out } = await turn("1");
    expect(out).not.toContain(key);
    expect(out).not.toContain("\u001b[31m");
    expect(out).toContain("  βήμα 1\n");
    expect(out).toContain("  βήμα 39\n");
    expect(out).not.toContain("βήμα 40");
    expect(out).toContain("[21 more lines: --json has them]");
    const { thought } = await seen("1");
    expect(thought?.text).toContain("βήμα 60");
    expect(thought?.text).not.toContain(key);
  });

  it("is in no step of the trace, in no number and in no support bundle", async () => {
    await shop.scene([says(thinks("Κρυφή σκέψη για τον κήπο."), text("Ναι."))]);
    expect((await shop.cli(["run", "Σκέψου και πες ναι"])).exit).toBe(0);
    expect((await seen("1")).thought?.text).toContain("κήπο");
    const spans = await lastSpans(shop);
    expect(spans.map(({ name }) => name)).toContain("harness.llm.call");
    expect(JSON.stringify(spans)).not.toContain("κήπο");
    const file = join(shop.root, "..", "bundle.json");
    const said = await shop.cli(["doctor", "--no-servers", "--bundle", file, "--yes"]);
    expect(said.exit, said.err).toBe(0);
    expect(readFileSync(file, "utf8") + said.out).not.toContain("κήπο");
  });

  it("is told as closed when the provider keeps the words to itself", async () => {
    // This one gives a closed text for the next request, and no word that anybody else could read.
    const { server } = await replay("openai-responses", [says(thinks(""), text("Ναι."))]);
    const provider = { id: "keeps", dialect: "openai-responses", base_url: `${server.url}/v1` };
    const models = [{ id: "closed", context_window: 64_000, max_output_tokens: 4_096 }];
    shop.models({ default: "keeps/closed", providers: [{ ...provider, models }] });
    expect((await shop.cli(["run", "Σκέψου κλειστά"])).exit).toBe(0);
    expect((await seen("1")).thought).toEqual({ text: "", closed: 1 });
    expect((await turn("1")).out).toContain(`${HEAD}\n  Its provider keeps it to itself.\n`);
  });
});
