/**
 * `past`: a run asks what was said earlier about its project (plan §7.2 deferred tools, §9.1, §9.4). The command line, the kernel, the record
 * and the memory program are the real ones. stands in: the replay server, for a real model, which would cost money, and the server in front
 * of it, for one that hands the words on to another computer.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { heardOf } from "./support/heard.ts";
import { type NamedServer, nameServer } from "./support/named-server.ts";
import { Workshop } from "./support/workshop.ts";

const ID = "qwen3:8b";
/** What a server on another computer costs has to be known, or nothing is sent to it. */
const FREE = {
  ...{ input_per_mtok: 0, cached_input_per_mtok: 0, output_per_mtok: 0 },
  as_of: "2026-12-01",
};
let shop: Workshop;
let named: NamedServer;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  await named.close();
  await closeReplays();
});
afterAll(() => shop.close());
beforeEach(async () => {
  await shop.scene([says(text("Έτοιμο."))]);
  await switched("on");
});

const switched = async (value: "on" | "off") =>
  expect((await shop.cli(["flags", "set", "tools.past", value])).exit).toBe(0);
const past = (values: object, id = "c1") => calls(call(id, "past"), args(values));

/** What the model says from now on. `sendsOn` is the other computer to which its server hands the words. */
async function model(turns: unknown[], sendsOn: string | null = null) {
  const server = await shop.modelSays(turns);
  await named?.close();
  named = await nameServer(server, ID);
  named.remote = sendsOn;
  const provider = {
    ...{ id: "here", dialect: "openai", base_url: `${named.url}/v1` },
    models: [{ id: ID, context_window: 128_000, price: FREE }],
  };
  shop.models({ default: `here/${ID}`, providers: [provider] });
  return server;
}
const FAR = "https://models.example:443";

async function ran(words: readonly string[]): Promise<{ run_id: string; session_id: string }> {
  const said = await shop.cli(["run", "--json", ...words]);
  expect(said.exit, said.err).toBe(0);
  const { run_id } = said.json() as { run_id: string };
  const { runs } = await shop.at.system.call("run.list", { limit: 50 });
  const found = runs.find((one) => one.run_id === run_id);
  return { run_id, session_id: found?.session_id ?? "" };
}

/** One earlier conversation: a question of the person and the answer. */
async function talked(goal: string, answer: string, sendsOn: string | null = null) {
  await model([says(text(answer))], sendsOn);
  return ran([goal]);
}

/** What the model reads after each of its calls. */
async function answersTo(turns: unknown[], sendsOn: string | null = null, goal = "Θυμήσου.") {
  const server = await model([...turns, says(text("Εντάξει."))], sendsOn);
  const run = await ran([goal]);
  const requests = server.player.requests.map(({ request }) => request);
  return { ...run, told: requests.slice(1).map(({ messages }) => messages.at(-1)?.text ?? "") };
}

interface Place {
  readonly link: string;
  readonly who: string;
  readonly when: string;
  readonly text: string;
}
const placesIn = (answer = "") =>
  answer
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Place);

describe("a run that asks what was said earlier", () => {
  it.each([
    ["Greek without accents", "θυρα του api", "Η θύρα του API είναι 8123."],
    ["English", "release branch name", "The release branch is called harbour."],
  ])("finds it in %s, with who said it and when", async (_what, query, answer) => {
    const { session_id } = await talked("Τι έχουμε πει; What did we agree?", answer);
    const { told } = await answersTo([past({ query })]);
    const [first] = placesIn(told[0]);
    expect(first).toMatchObject({ who: "assistant", text: expect.stringContaining(answer) });
    expect(first?.link).toMatch(new RegExp(`^session://${session_id}/`));
    expect(first?.when).toMatch(/^2\d{3}-\d\d-\d\d \d\d:\d\d$/);
  });

  it("knows the words of the person from those of the model and of a tool", async () => {
    await model([
      calls(call("r1", "read"), args({ path: "a.txt" })),
      says(text("Το μοντέλο λέει: κουκουβάγια.")),
    ]);
    await ran(["Ο άνθρωπος λέει: κουκουβάγια."]);
    const { told } = await answersTo([past({ query: "κουκουβάγια" })]);
    expect(placesIn(told[0]).map(({ who, text }) => [who, text.slice(0, 11)])).toEqual(
      expect.arrayContaining([
        ["user", "Ο άνθρωπος "],
        ["assistant", "Το μοντέλο "],
      ]),
    );
  });

  it("opens one place whole, and goes on where it was cut", async () => {
    const long = `${"Αρχή. ".repeat(3_000)}Το σύνθημα είναι ανεμώνη. ${"Τέλος. ".repeat(3_000)}`;
    await talked("Πες μου πολλά.", long);
    const { told } = await answersTo([past({ query: "ανεμώνη" })]);
    const link = placesIn(told[0])[0]?.link ?? "";
    const opened = await answersTo([past({ open: link })]);
    const [place] = placesIn(opened.told[0]) as (Place & { before?: string; after?: string })[];
    expect(place?.text).toContain("Το σύνθημα είναι ανεμώνη.");
    expect(Buffer.byteLength(place?.text ?? "")).toBeLessThan(12_000);
    expect(place).toMatchObject({ who: "assistant", before: expect.any(String) });
    const next = await answersTo([past({ open: place?.after ?? "" })]);
    const [more] = placesIn(next.told[0]);
    // It goes on: the end of the first part stands in the next one too, and there is more behind it.
    expect(more?.text).toContain((place?.text ?? "").slice(-200));
    expect(more?.text).not.toBe(place?.text);
  });

  it("does not find its own question, and finds its own conversation when it asks for that", async () => {
    await talked("Κάτι άλλο;", "Ναι.");
    const goal = "Βρες το πτερύγιο.";
    const { told } = await answersTo(
      [past({ query: "πτερύγιο" }), past({ query: "πτερύγιο", here: true }, "c2")],
      null,
      goal,
    );
    expect(placesIn(told[0])).toEqual([]);
    expect(told[0]).toContain("Nothing in the earlier conversations of this project fits");
    expect(placesIn(told[1])).toContainEqual(expect.objectContaining({ who: "user", text: goal }));
  });

  it("neither finds nor opens what was said in another project", async () => {
    await talked("Μυστικό;", "Το άλλο έργο λέγεται φλαμίνγκο.");
    const seen = await answersTo([past({ query: "φλαμίνγκο" })]);
    const { link } = placesIn(seen.told[0])[0] as Place;
    await shop.scene([says(text("Έτοιμο."))]);
    const { told } = await answersTo([past({ query: "φλαμίνγκο" }), past({ open: link }, "c2")]);
    expect(placesIn(told[0])).toEqual([]);
    expect(told[1]).toContain("ERR_NOT_FOUND");
    expect(told.join()).not.toContain("λέγεται");
  });

  it("is told which link is none, and that a call needs exactly one wish", async () => {
    const { told } = await answersTo([
      past({ open: "session://x" }),
      past({}, "c2"),
      past({ query: "α", open: "session://a/1/b" }, "c3"),
    ]);
    expect(told[0]).toContain("ERR_LINK");
    for (const answer of told.slice(1)) expect(answer).toContain("ERR_TOOL_ARGUMENTS");
  });

  it("says in the record how often the tool was used, and there is none without its switch", async () => {
    const { run_id } = await answersTo([past({ query: "κάτι" })]);
    expect((await heardOf(shop.at.system, run_id))?.flags).toEqual([
      { flag_id: "tools.past", times: 1 },
    ]);
    await switched("off");
    const server = await model([says(text("Ναι."))]);
    await ran(["Τίποτα."]);
    expect(server.player.requests[0]?.request.tools.map(({ name }) => name)).not.toContain("past");
  });
});

describe("what was said to a model on this computer", () => {
  const SECRET = "Ο κωδικός της πόρτας είναι βάτραχος.";

  it("is found by a run that stays here", async () => {
    await talked("Θυμήσου τον κωδικό.", SECRET);
    const { told } = await answersTo([past({ query: "κωδικός πόρτας" })]);
    expect(placesIn(told[0])[0]?.text).toContain("βάτραχος");
  });

  it("is neither shown nor opened to a model on another computer, which hears the same words in every case", async () => {
    await talked("Θυμήσου τον κωδικό.", SECRET);
    const { told } = await answersTo([past({ query: "κωδικός πόρτας" })]);
    const { link } = placesIn(told[0])[0] as Place;
    const far = await answersTo(
      [
        past({ query: "κωδικός πόρτας" }),
        past({ query: "δεν ειπώθηκε ποτέ" }, "c2"),
        past({ open: link }, "c3"),
      ],
      FAR,
      "Ποιος είναι;",
    );
    expect(far.told.join("\n")).not.toContain("βάτραχος");
    expect(far.told[0]).toContain("Conversations that stay on this computer were not looked at");
    // Whoever asks cannot find out by asking what was said there.
    expect(far.told[1]).toBe(far.told[0]);
    expect(far.told[2]).toContain("ERR_NOT_FOUND");
  });

  it("does not hide what was said to a model on another computer before", async () => {
    await talked("Κάτι για εδώ;", "Εδώ μένει ο βάτραχος.");
    await talked("Κάτι για αλλού;", "Αλλού πάει ο βάτραχος.", FAR);
    const { told } = await answersTo([past({ query: "βάτραχος" })], FAR, "Ποιος;");
    expect(placesIn(told[0]).map(({ text }) => text)).toEqual(["Αλλού πάει ο βάτραχος."]);
  });
});
