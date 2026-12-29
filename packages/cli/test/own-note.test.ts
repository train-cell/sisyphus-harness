/**
 * `note`: a run keeps something for later (plan §7.2 deferred tools, §9.1). The command line, the kernel, the memory program and the files are
 * the real ones. stands in: the replay server, for a real model, which would cost money, and the server in front of it, for one that hands
 * the words on to another computer.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { memoryProgramOf } from "../src/web/memory.ts";
import { projectIdOf, writeNote } from "./support/notes.ts";
import { FAR, TwoPlaces } from "./support/two-places.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
let places: TwoPlaces;

beforeAll(async () => {
  shop = await Workshop.open();
  places = new TwoPlaces(shop);
  for (const id of ["tools.note", "tools.recall"])
    expect((await shop.cli(["flags", "set", id, "on"])).exit).toBe(0);
});
beforeEach(() => shop.scene([says(text("Έτοιμο."))]));
afterEach(async () => {
  await places.close();
  await closeReplays();
});
afterAll(() => shop.close());

const DONE = says(text("Εντάξει."));
const note = (values: object, id = "c1") => calls(call(id, "note"), args(values));
const recall = (query: string, id = "c9") => calls(call(id, "recall"), args({ query }));
const PORT = { kind: "fact", title: "Θύρα του API", text: "Η θύρα του API είναι 8123." };
const EDITS = ["-m", "accept-edits"];

interface Wish {
  readonly sendsOn?: string | null;
  readonly words?: readonly string[];
  /** The computer of a second model that the run may go to. */
  readonly orElse?: string;
  readonly around?: Parameters<Workshop["cli"]>[1];
  /** How the command ends. */
  readonly exit?: number;
}

/** What the model reads after each of its calls. */
async function answersTo(turns: unknown[], wish: Wish = {}) {
  const { sendsOn = null, orElse = null, words = EDITS, around = {}, exit = 0 } = wish;
  const server = await places.model([...turns, DONE], sendsOn, orElse);
  const run = await places.ran(["Κράτα το.", ...words], around, exit);
  const requests = server.player.requests.map(({ request }) => request);
  const told = requests.slice(1).map(({ messages }) => messages.at(-1)?.text ?? "");
  return { ...run, told, tools: requests[0]?.tools.map(({ name }) => name) ?? [] };
}

/** Everything below the memory folder of this layer. */
function notesOf(layer: string): string[] {
  const folder = join(shop.at.home, "memory", layer);
  if (!existsSync(folder)) return [];
  const names = readdirSync(folder, { recursive: true, encoding: "utf8" });
  return names
    .filter((name) => name.endsWith(".md"))
    .map((name) => readFileSync(join(folder, name), "utf8"));
}
const mineIn = async (layer: string): Promise<string[]> => {
  const project = await projectIdOf(shop);
  return notesOf(layer).filter((one) => one.includes(project));
};

/** The person sees the notes that wait and says yes to all of them. */
async function personSaysYes(): Promise<string[]> {
  const memory = memoryProgramOf(shop.at.home, { asOwner: true });
  try {
    const project = await projectIdOf(shop);
    const waiting = (await memory?.ask("waiting", { project })) as {
      note: { note_id: string; content_sha256: string };
      body: string;
    }[];
    for (const { note } of waiting)
      await memory?.ask("confirm", { note: note.note_id, claim_sha256: note.content_sha256 });
    return waiting.map(({ body }) => body.trim());
  } finally {
    await memory?.close();
  }
}

describe("a run that keeps a fact", () => {
  it("writes a file that names its conversation, and nobody finds it before the person says yes", async () => {
    const { told, session_id } = await answersTo([note(PORT), recall("θύρα API")]);
    expect(told[0]).toContain("It waits for the user");
    expect(told[1]).toContain("No note of this project fits");
    const [file = "", ...others] = await mineIn("20_semantic");
    expect(others).toEqual([]);
    expect(file).toContain("Η θύρα του API είναι 8123.");
    expect(file).toContain(session_id);
    expect(file).not.toContain("origin: user");

    expect(await personSaysYes()).toEqual([PORT.text]);
    const after = await answersTo([recall("θύρα API")]);
    expect(after.told[0]).toContain("8123");
  });

  it("is not confirmed because the model says it again in other conversations", async () => {
    for (const _ of [1, 2, 3]) {
      const { told } = await answersTo([note(PORT), recall("θύρα API")]);
      expect(told[0]).toContain("It waits for the user");
      expect(told[1]).toContain("No note of this project fits");
    }
    expect(await mineIn("20_semantic")).toHaveLength(1);
  });

  it("keeps nothing with a secret in it, and nothing that the text itself hides from the AI", async () => {
    const key = `sk-${"proj-"}${"a1B2".repeat(8)}`;
    // One that is known by nothing but that the person has stored it.
    const stored = ["πόρτα", "4417", "κοχύλι"].join("-");
    await shop.at.owner.call("trust.secret_set", { name: "door.code", value: stored });
    const { told } = await answersTo([
      note({ ...PORT, text: `Το κλειδί είναι ${key}` }),
      note({ ...PORT, text: `Ο κωδικός είναι ${stored}` }, "c4"),
      note({ ...PORT, text: "Μην το διαβάσεις #noai" }, "c2"),
      note({ ...PORT, title: "  " }, "c3"),
    ]);
    expect(told[0]).toContain("ERR_HAS_SECRET");
    expect(told[1]).toContain("ERR_HAS_SECRET");
    expect(told[2]).toContain("ERR_NOTE_HIDDEN");
    expect(told[3]).toContain("ERR_TOOL_ARGUMENTS");
    expect(await mineIn("20_semantic")).toEqual([]);
  });
});

describe("a correction", () => {
  it("ends the old note only with the yes of the person", async () => {
    await writeNote(shop, {
      ...{ rel: "10_episodic/old-port.md", title: "Θύρα" },
      body: "Η θύρα του API είναι 7000.",
    });
    const corrects = "note-old-port";
    const { told } = await answersTo([note({ ...PORT, corrects }), recall("θύρα API")]);
    expect(told[0]).toContain("It waits for the user");
    expect(told[1]).toContain("7000");
    expect(told[1]).not.toContain("8123");
    await personSaysYes();
    const after = await answersTo([recall("θύρα API")]);
    expect(after.told[0]).toContain("8123");
    expect(after.told[0]).not.toContain("7000");
  });

  it("never counts at once, and says the same about a note of another project as about none", async () => {
    await writeNote(shop, {
      ...{ rel: "10_episodic/foreign.md", project: "proj-other" },
      ...{ title: "Ξένη", body: "Ξένη σημείωση." },
    });
    // Here a note of the day would count at once.
    const { told } = await answersTo(
      [
        note({ ...PORT, kind: "day", corrects: "note-foreign" }),
        note({ ...PORT, corrects: "note-foreign" }, "c2"),
        note({ ...PORT, corrects: "note-foreigm" }, "c3"),
      ],
      { sendsOn: FAR },
    );
    expect(told[0]).toContain("ERR_APPROVAL_REQUIRED");
    expect(told[1]).toContain("ERR_NOT_FOUND");
    expect(told[2]).toBe(told[1]);
    expect(await mineIn("20_semantic")).toEqual([]);
  });
});

describe("a note of the day", () => {
  const DAY = { kind: "day", title: "Release", text: "Σήμερα βγήκε η έκδοση με το όνομα κοχύλι." };

  it("counts at once when the words have left this computer anyway", async () => {
    const { told } = await answersTo([note(DAY)], { sendsOn: FAR });
    expect(told[0]).toContain("It is found from now on");
    const later = await answersTo([recall("κοχύλι")], { sendsOn: FAR });
    expect(later.told[0]).toContain("κοχύλι");
    // Whoever reads it does not take it for something that a person has said.
    expect(later.told[0]).toContain('"by":"an agent"');
  });

  it("is refused where the conversation stays here, and the same words can wait for the person", async () => {
    const { told } = await answersTo([note(DAY), note({ ...DAY, kind: "fact" }, "c2")]);
    expect(told[0]).toContain("ERR_APPROVAL_REQUIRED");
    expect(told[1]).toContain("It waits for the user");
    expect(await mineIn("10_episodic")).toEqual([]);
  });

  it("is refused too when the model works here and the run could only go somewhere else", async () => {
    const { told, run_id } = await answersTo([note(DAY)], { orElse: FAR });
    const { contract } = await shop.at.system.call("run.get", { run_id });
    expect(contract.privacy.local_only).toBe(false);
    expect(told[0]).toContain("ERR_APPROVAL_REQUIRED");
    expect(await mineIn("10_episodic")).toEqual([]);
  });
});

describe("the mode of the run", () => {
  it("gives no such tool to a plan", async () => {
    const { tools } = await answersTo([], { words: ["-m", "plan"] });
    expect(tools).toContain("recall");
    expect(tools).not.toContain("note");
  });

  it("asks the person first when every change is asked for, with the words of the note", async () => {
    // Nobody says yes to the note, so it is not kept, and somebody is needed (D219).
    const alone = await answersTo([note(PORT)], { words: ["-m", "ask"], exit: 3 });
    expect(alone.told[0]).toContain("ERR_APPROVAL_DENIED");
    expect(await mineIn("20_semantic")).toEqual([]);
    const around = { isTerminal: true, replies: [["Allow this once?", "y"]] } as Wish["around"];
    const asked = await answersTo([note(PORT)], { words: ["-m", "ask"], ...{ around } });
    expect(asked.said.err).toContain(PORT.text);
    expect(asked.told[0]).toContain("It waits for the user");
  });
});
