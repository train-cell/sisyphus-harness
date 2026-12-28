/** `/compact WORDS`: what the person wants kept goes into the summary before the next request, and a wish that is too long is refused (M1.9 f-terminal §3). Real program, kernel and runs, and the model is played. */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { Workshop } from "../support/workshop.ts";
import { Opened, until } from "./support/desk.ts";

let shop: Workshop;
const open: Opened[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  for (const { desk, kernel } of open.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
  await closeReplays();
});
afterAll(() => shop.close());

async function fresh(env: Readonly<Record<string, string>> = {}): Promise<Opened> {
  const one = new Opened(shop, { env });
  open.push(one);
  await one.desk.open();
  return one;
}
const ended = (one: Opened, count: number) =>
  until(() => one.desk.task === null && one.of("receipt").length === count);
type Scene = Awaited<ReturnType<Workshop["scene"]>>;
const asked = ({ player }: Scene, at: number) =>
  (player.requests.at(at)?.request.messages ?? []).map((one) => one.text).join("\n");

describe("/compact with words", () => {
  it("answers a Greek terminal in Greek, with and without words", async () => {
    await shop.scene([says(text("Ένα.")), says(text("Δύο."))]);
    const one = await fresh({ LANG: "el_GR.UTF-8", LC_ALL: "" });
    await one.desk.submit("/compact");
    expect(one.lines.at(-1)).toContain("δεν υπάρχει τίποτα να συντομευτεί ακόμη");
    await one.desk.submit(`/compact ${"λ".repeat(1_001)}`);
    expect(one.lines.at(-1)).toContain("Το /compact κρατά το πολύ 1000 γράμματα");
    await one.desk.submit("Γεια");
    await ended(one, 1);
    await one.desk.submit("/compact");
    const asked =
      "πριν από το επόμενο αίτημα μια περίληψη παίρνει τη θέση των παλιότερων μηνυμάτων";
    expect(one.lines.at(-1)).toContain(asked);
    expect(one.lines.at(-1)).not.toContain("τα λόγια σου");
    await one.desk.submit("/compact Κράτα το 42");
    expect(one.lines.at(-1)).toContain("τα λόγια σου μπαίνουν στην περίληψη ως αυτό που θέλεις");
  });

  it("refuses words that are too long, and puts the others into the summary as the wish of the person", async () => {
    const server = await shop.scene([
      calls(call("c1", "read"), args({ path: "a.txt" })),
      // Long enough that a summary of the older messages saves something: a short conversation stays as it is.
      says(text("Ένα. ".repeat(4_000))),
      says(text("Δύο.")),
      says(text("Τρία.")),
    ]);
    const one = await fresh();
    await one.desk.submit(`/compact ${"λ".repeat(1_001)}`);
    expect(one.lines.join("\n")).toContain("/compact keeps at most 1000 letters");
    await one.desk.submit("Διάβασε το a.txt");
    await ended(one, 1);
    await one.desk.submit("/compact Κράτα το a.txt και τον αριθμό 42");
    expect(one.lines.join("\n")).toContain("your words go into the summary as what you want kept");
    await one.desk.submit("Και τώρα;");
    await ended(one, 2);
    // The last request is the one of the run that took the wish.
    const request = asked(server, -1);
    expect(request).toContain("Τι ζήτησε ο χρήστης να μείνει");
    expect(request).toContain("Κράτα το a.txt και τον αριθμό 42");
    expect(request.indexOf("Κράτα το a.txt")).toBeLessThan(request.indexOf("Διάβασε"));
  });
});
