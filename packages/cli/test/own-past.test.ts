/**
 * `past`: a run asks what was said earlier about its project (plan §7.2 deferred tools, §9.1, §9.4). The command line, the kernel, the record
 * and the memory program are the real ones. stands in: the replay server, for a real model, which would cost money, and the server in front
 * of it, for one that hands the words on to another computer.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { insideOfKey } from "../../tools/test/support/made-up-key.ts";
import { cutOff } from "./support/cut-off.ts";
import { heardOf } from "./support/heard.ts";
import { FAR, MODEL, TwoPlaces } from "./support/two-places.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
let places: TwoPlaces;

beforeAll(async () => {
  shop = await Workshop.open();
  places = new TwoPlaces(shop);
});
afterEach(async () => {
  await places.close();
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

/** One earlier conversation: a question of the person and the answer. */
async function talked(goal: string, answer: string, sendsOn: string | null = null) {
  await places.model([says(text(answer))], sendsOn);
  return places.ran([goal]);
}

/** What the model reads after each of its calls. */
async function answersTo(turns: unknown[], sendsOn: string | null = null, goal = "Θυμήσου.") {
  const server = await places.model([...turns, says(text("Εντάξει."))], sendsOn);
  const run = await places.ran([goal]);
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
    await places.model([
      calls(call("r1", "read"), args({ path: "a.txt" })),
      says(text("Το μοντέλο λέει: κουκουβάγια.")),
    ]);
    await places.ran(["Ο άνθρωπος λέει: κουκουβάγια."]);
    const { told } = await answersTo([past({ query: "κουκουβάγια" })]);
    expect(placesIn(told[0]).map(({ who, text }) => [who, text.slice(0, 11)])).toEqual(
      expect.arrayContaining([
        ["user", "Ο άνθρωπος "],
        ["assistant", "Το μοντέλο "],
      ]),
    );
  });

  it("does not call the task of a scheduled job the word of the person", async () => {
    const { system } = shop.at;
    const { run_id } = await talked("Πού μένει η φάλαινα;", "Στη θάλασσα.");
    const { project_id } = (await system.call("run.get", { run_id })).contract.project;
    const { session_id } = await system.call("ledger.session_create", {
      ...{ surface: "cron", mode: "accept_edits", model_profile: MODEL, project_id },
    });
    const entry = { turn_index: 1, role: "user", body: "Μέτρα κάθε φάλαινα.", project_id };
    await system.call("ledger.append_entry", { session_id, ...entry });
    const { told } = await answersTo([past({ query: "φάλαινα" })]);
    const who = placesIn(told[0]).map((place) => [place.text, place.who]);
    expect(who).toContainEqual(["Μέτρα κάθε φάλαινα.", "a job of the harness"]);
    expect(who).toContainEqual(["Πού μένει η φάλαινα;", "user"]);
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
    const server = await places.model([says(text("Ναι."))]);
    await places.ran(["Τίποτα."]);
    expect(server.player.requests[0]?.request.tools.map(({ name }) => name)).not.toContain("past");
  });
});

it("shows no stored secret, neither among the places nor in one that is opened", async () => {
  const secret = ["probe", "9A8b7C6d5E4f3G2h1J0k"].join("-");
  await talked("Ποιο είναι;", `Το κλειδί είναι ${secret} και το ζώο ασβός.`);
  const name = "test-key";
  await shop.at.owner.call("trust.secret_set", { name, value: secret });
  try {
    const seen = await answersTo([past({ query: "ασβός" })]);
    const { link } = placesIn(seen.told[0])[0] as Place;
    const { told } = await answersTo([past({ open: link })]);
    for (const answer of [seen.told[0], told[0]]) {
      expect(answer).toContain("ασβός");
      expect(answer).not.toContain(secret);
    }
  } finally {
    await shop.at.owner.call("trust.secret_delete", { name });
  }
});

it("shows no part of a private key, whose ends lie outside of what it shows", async () => {
  // The record took them for ordinary words: this model wrote the lines of a key without the first and the last one.
  const lines = insideOfKey(40);
  const long = `${"Αρχή. ".repeat(1_400)}Εδώ είναι η αμμουδιά:\n${lines.join("\n")}\n${"Τέλος. ".repeat(1_400)}`;
  await talked("Τι είναι στο αρχείο;", long);
  const { told } = await answersTo([past({ query: "αμμουδιά" })]);
  const [found] = placesIn(told[0]);
  const opened = await answersTo([past({ open: found?.link ?? "" })]);
  const [place] = placesIn(opened.told[0]);
  expect(place?.text).toContain("Εδώ είναι η αμμουδιά:");
  expect(place?.text).toContain("[private key removed]");
  for (const line of lines)
    for (const shown of [told[0], opened.told[0]]) expect(shown).not.toContain(line.slice(0, 20));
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

  it("stays here also when the run had begun with a model on another computer", async () => {
    // Many events lie between the two models.
    const work = Array.from({ length: 8 }, (_, n) => writes(`f${n}.txt`, "x\n", `w${n}`));
    await places.model([...work, bash("touch x")], FAR);
    const run_id = await cutOff(shop, "Φτιάξε τα αρχεία.", undefined, ["-m", "accept-edits"]);
    await places.model([says(text("Εδώ λέω: κάστορας."))]);
    const done = await shop.cli(["resume", run_id]);
    expect(done.exit, done.err).toBe(0);
    const near = await answersTo([past({ query: "κάστορας" })]);
    expect(placesIn(near.told[0])[0]?.text).toContain("κάστορας");
    const { told } = await answersTo([past({ query: "κάστορας" })], FAR, "Ποιος;");
    expect(placesIn(told[0])).toEqual([]);
  });

  it("stays here also in a fork that goes on with a model on another computer", async () => {
    const { run_id } = await talked("Πες κάτι.", "Εδώ λέω: πελαργός.");
    const fork = await shop.cli(["fork", run_id, "--json"]);
    const { session_id } = fork.json() as { session_id: string };
    await places.model([says(text("Εντάξει."))], FAR);
    await places.ran(["--session", session_id, "--model", MODEL, "Πάμε."]);
    const { told } = await answersTo([past({ query: "πελαργός" })], FAR, "Ποιος;");
    expect(placesIn(told[0])).toEqual([]);
  });

  it("does not tell that it is there when a link names this conversation and an entry of that one", async () => {
    await talked("Πες κάτι.", "Εδώ λέω: φώκια.");
    const seen = await answersTo([past({ query: "φώκια" })]);
    const entry = /[^/#]+(?=#)/u.exec(placesIn(seen.told[0])[0]?.link ?? "")?.[0] ?? "";
    expect(entry).toMatch(/^entry-/);
    const { session_id } = await talked("Κάτι άλλο.", "Ναι.", FAR);
    const open = (name: string, id: string) =>
      past({ open: `session://${session_id}/1/${name}` }, id);
    const server = await places.model(
      [open(entry, "c1"), open("entry-none", "c2"), says(text("Εντάξει."))],
      FAR,
    );
    await places.ran(["--session", session_id, "Άνοιξέ το."]);
    const [there, none] = server.player.requests
      .slice(1)
      .map(({ request }) => request.messages.at(-1)?.text);
    expect(there).toContain("ERR_NOT_FOUND");
    expect(there).toBe(none);
  });

  it("does not hide what was said to a model on another computer before", async () => {
    await talked("Κάτι για εδώ;", "Εδώ μένει ο βάτραχος.");
    await talked("Κάτι για αλλού;", "Αλλού πάει ο βάτραχος.", FAR);
    const { told } = await answersTo([past({ query: "βάτραχος" })], FAR, "Ποιος;");
    expect(placesIn(told[0]).map(({ text }) => text)).toEqual(["Αλλού πάει ο βάτραχος."]);
  });
});
