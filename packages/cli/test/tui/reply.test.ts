/** `/reply`: the next message is about one answer of before. The terminal, the desk and the kernel are real. */
import { writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { Workshop } from "../support/workshop.ts";
import { Opened, until } from "./support/desk.ts";
import { Terminal } from "./support/pty.ts";
import { KEY } from "./support/virtual.ts";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });
let shop: Workshop;
const open: (() => Promise<unknown>)[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  for (const close of open.splice(0)) await close();
  await closeReplays();
});
afterAll(() => shop.close());

type Scene = Awaited<ReturnType<Workshop["scene"]>>;
/** The last words of the person in each request. What the program says to the model stands beside them. */
const asked = (server: Scene) =>
  server.player.requests.map(
    ({ request }) =>
      request.messages.findLast(({ role, text }) => role === "user" && !text.startsWith("<notice>"))
        ?.text ?? "",
  );
async function fresh(env: Record<string, string> = {}): Promise<Opened> {
  const one = new Opened(shop, { env });
  open.push(async () => {
    await one.desk.close(5_000);
    await one.kernel.close();
  });
  await one.desk.open();
  return one;
}
async function told(one: Opened, words: string, count: number): Promise<void> {
  await one.desk.submit(words);
  await until(() => one.desk.task === null && one.of("receipt").length === count);
}
const answers = (...all: string[]) => all.map((one) => says(text(one)));

describe("/reply on the real screen", () => {
  it("shows the answer above the line, and the model gets which one is meant, once", async () => {
    const server = await shop.scene(answers("Πρώτη απάντηση.", "Γιατί έτσι.", "Ναι."));
    const at = new Terminal(shop, { rows: 40 });
    open.push(() => at.close());
    await at.sees("nothing works and nothing waits");
    at.type("ένα", KEY.enter);
    await at.sees("Πρώτη απάντηση.");
    await at.sees("succeeded");
    at.type("/reply", KEY.enter);
    await at.sees("↩ about: “Πρώτη απάντηση.”");
    at.save("reply");
    at.type("Γιατί;", KEY.enter);
    await at.sees("Γιατί έτσι.");
    await at.seesNot("↩ about");
    at.type("Εντάξει", KEY.enter);
    await at.sees("Ναι.");
    const all = asked(server);
    expect(all[1]).toBe("Γιατί;\n\n[About answer 1 of this conversation: “Πρώτη απάντηση.”]");
    expect(all.at(-1)).toContain("Εντάξει");
    expect(all.at(-1)).not.toContain("About answer");
  });
});

describe("/reply", () => {
  it("means the last answer without a number, and none takes it away again", async () => {
    const server = await shop.scene(answers("Ένα.", "Δύο.", "Τρία.", "Τέσσερα."));
    const one = await fresh();
    await one.desk.submit("/reply");
    expect(one.lines.at(-1)).toContain("there is no answer yet");
    await told(one, "α", 1);
    await told(one, "β", 2);
    await one.desk.submit("/reply");
    expect(one.lines.at(-1)).toContain("your next message is about this answer: “Δύο.”");
    await one.desk.submit("/reply none");
    await told(one, "γ", 3);
    await one.desk.submit("/reply 9");
    expect(one.lines.at(-1)).toContain("has only 3 answers");
    await one.desk.submit("/reply x");
    expect(one.lines.at(-1)).toContain("/reply takes the number of an answer");
    await one.desk.submit("/reply 3");
    await told(one, "δ", 4);
    expect(asked(server)).toEqual([
      ...["α", "β", "γ", "δ\n\n[About answer 1 of this conversation: “Ένα.”]"],
    ]);
  });

  it("brings no file along that only the answer names", async () => {
    const server = await shop.scene(answers("Δες το @a.txt για αυτό.", "Εντάξει."));
    writeFileSync(shop.inProject("a.txt"), "μόνο για μένα");
    const one = await fresh();
    await told(one, "α", 1);
    await one.desk.submit("/reply");
    await told(one, "Γιατί;", 2);
    expect(JSON.stringify(server.player.requests.at(-1)?.request.messages)).not.toContain(
      "μόνο για μένα",
    );
    expect(asked(server).at(-1)).toContain("“Δες το @a.txt για αυτό.”");
  });

  it("comes back with Ctrl-R as the words alone: in another conversation the number would mean another answer", async () => {
    await shop.scene(answers("Ένα.", "Δύο."));
    const one = await fresh();
    await told(one, "α", 1);
    await one.desk.submit("/reply");
    await told(one, "Γιατί έτσι;", 2);
    expect(await one.desk.typed()).toEqual(["Γιατί έτσι;", "α"]);
  });

  it("belongs to its conversation: a new one knows nothing of it", async () => {
    const server = await shop.scene(answers("Ένα.", "Άλλο."));
    const one = await fresh();
    await told(one, "α", 1);
    await one.desk.submit("/reply");
    await one.desk.submit("/new");
    // It clears the screen, and the count with it.
    await told(one, "β", 1);
    expect(asked(server).at(-1)).toBe("β");
  });

  it("speaks Greek with a person who does", async () => {
    await shop.scene(answers("Ένα."));
    const one = await fresh({ LANG: "el_GR.UTF-8" });
    await one.desk.submit("/reply");
    expect(one.lines.at(-1)).toContain("δεν υπάρχει απάντηση ακόμη");
  });
});
