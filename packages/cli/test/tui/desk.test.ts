/** A conversation from the first goal on: the real kernel, runs and files, a scripted model, and no screen (plan §14, H13). */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { BRAND } from "@harness/protocol";
import { SessionTrees } from "@harness/runtime";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { readTerminalSettings } from "../../src/tui/settings.ts";
import { bash, Workshop, writes } from "../support/workshop.ts";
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

async function opened(turns: unknown[], given = {}): Promise<Opened> {
  await shop.scene(turns);
  return again(given);
}
async function again(given = {}, sessionId?: string): Promise<Opened> {
  const one = new Opened(shop, given);
  open.push(one);
  await one.desk.open(sessionId);
  return one;
}

describe("a task", () => {
  it("goes from the goal to the receipt, with its words, calls, checks and changes", async () => {
    const at = await opened([writes("b.txt", "δύο\n"), says(text("Έγραψα το b.txt."))]);
    await at.desk.submit("/mode accept-edits");
    await at.desk.submit("Γράψε το b.txt");
    expect(readFileSync(shop.inProject("b.txt"), "utf8")).toBe("δύο\n");
    const said = at.lines;
    expect(said).toEqual([
      "note: the mode of the next task is accept-edits",
      expect.stringMatching(/^note: replay\/replay-model: you have chosen it\. At most /),
      "goal: Γράψε το b.txt",
      "call: write b.txt done",
      "text: Έγραψα το b.txt.",
      "changes: b.txt new",
      "receipt: succeeded",
    ]);
    expect(at.view.files[0]?.lines).toEqual([{ sign: "+", old: null, now: 1, text: "δύο" }]);
    expect(at.view.spent.turns).toBe(2);
    expect(at.view.context.window).toBe(128_000);
    expect(at.desk.task).toBeNull();
  });

  it("goes on with the conversation, and with its limits", async () => {
    const at = await opened([says(text("Ένα.")), says(text("Δύο."))]);
    await at.desk.submit("/budget --max-turns 7");
    await at.desk.submit("Πρώτο");
    const first = at.desk.sessionId;
    await at.desk.submit("Δεύτερο");
    expect(at.desk.sessionId).toBe(first);
    expect(at.desk.caps.max_turns).toBe(7);
    expect(at.lines.filter((line) => line.startsWith("receipt"))).toHaveLength(2);
  });

  it("gives the words back when nothing could begin", async () => {
    const at = await opened([says(text("–"))]);
    await at.desk.submit("/άγνωστο κάτι");
    expect(at.givenBack).toEqual(["/άγνωστο κάτι"]);
    expect(at.lines.join("\n")).toContain("there is no /άγνωστο here");
    expect(at.lines.at(-1)).toContain("/help lists the commands");
    expect(at.desk.task).toBeNull();
  });
});

describe("a question", () => {
  it("about a file shows the lines that it would write, and after a no nothing is written", async () => {
    const at = await opened([writes("b.txt", "δύο\n"), says(text("Εντάξει."))]);
    const task = at.desk.submit("Γράψε το b.txt");
    expect(await at.asks()).toContain("run scope: the whole project");
    const { change } = at.asked[0] ?? {};
    expect(change).toMatchObject({ path: "b.txt", how: "new" });
    expect(change?.lines.map((line) => line.sign + line.text)).toEqual(["+δύο"]);
    at.answers(false);
    await task;
    expect(existsSync(shop.inProject("b.txt"))).toBe(false);
    expect(at.lines).toContain("text: Εντάξει.");
    // The run says only that a call was refused. What it was is known here.
    expect(at.lines).toContain("note: you said no: write b.txt");
  });

  it("about a command shows all of it, and after a yes it runs once", async () => {
    const at = await opened([bash("mkdir δοκιμή && touch δοκιμή/x"), says(text("Έγινε."))]);
    const task = at.desk.submit("Φτιάξε τον φάκελο");
    const rows = await at.asks();
    expect(rows).toContain("command: mkdir δοκιμή && touch δοκιμή/x");
    expect(rows).toMatch(/revision: 0/);
    expect(rows).toMatch(/ends: .*in 3 h 59 min|ends: .*in 4 h 0 min/);
    at.answers(true);
    await task;
    expect(existsSync(shop.inProject("δοκιμή/x"))).toBe(true);
    expect(at.of("receipt")[0]?.receipt.approvals).toHaveLength(1);
  });

  it("is gone from the screen when somebody else has answered it", async () => {
    const at = await opened([bash("touch x"), says(text("Έγινε."))]);
    const task = at.desk.submit("Φτιάξε το x");
    await at.asks();
    expect((await shop.cli(["approve", await shop.questionCode(), "--yes"])).exit).toBe(0);
    await task;
    expect(at.question).toBeNull();
    expect(existsSync(shop.inProject("x"))).toBe(true);
  });
});

describe("words while a task works", () => {
  it("steer it after its current call, and are seen as waiting until then", async () => {
    const server = await shop.scene([bash("touch x"), says(text("Όπως είπες."))]);
    const at = await again();
    const task = at.desk.submit("Φτιάξε το x");
    await at.asks();
    await at.desk.submit("και μετά σταμάτα");
    expect(at.view.waiting).toMatchObject([{ text: "και μετά σταμάτα", kind: "steer" }]);
    at.answers(true);
    await task;
    expect(at.view.waiting).toEqual([]);
    const said = at.lines;
    expect(said.indexOf("steer: και μετά σταμάτα")).toBeGreaterThan(
      said.indexOf("call: bash: touch x done"),
    );
    expect(JSON.stringify(server.player.requests.at(-1))).toContain("και μετά σταμάτα");
  });

  it("send a text of the project by its name, and what is no name goes back into the line", async () => {
    const server = await shop.scene([bash("touch x"), says(text("Όπως είπες."))]);
    mkdirSync(shop.inProject(".claude/commands"), { recursive: true });
    writeFileSync(shop.inProject(".claude/commands/έλεγχος.md"), "Έλεγξε και το $ARGUMENTS.\n");
    const at = await again();
    const task = at.desk.submit("Φτιάξε το x");
    await at.asks();
    await at.desk.submit("/τίποτα εδώ");
    expect(at.givenBack).toEqual(["/τίποτα εδώ"]);
    await at.desk.submit("/έλεγχος αρχείο y");
    expect(at.view.waiting).toMatchObject([{ text: "/έλεγχος αρχείο y", kind: "steer" }]);
    at.answers(true);
    await task;
    expect(at.lines).toContain("steer: /έλεγχος αρχείο y");
    expect(JSON.stringify(server.player.requests.at(-1))).toContain("Έλεγξε και το αρχείο y.");
  });

  it("wait for the end of the task when they are queued, and are the next one then", async () => {
    const at = await opened([bash("touch x"), says(text("Ένα.")), says(text("Δύο."))]);
    const task = at.desk.submit("Φτιάξε το x");
    await at.asks();
    await at.desk.queue("Μετά γράψε δύο");
    expect(at.view.waiting).toMatchObject([{ kind: "queue" }]);
    at.answers(true);
    await task;
    expect(at.lines.filter((line) => /^(goal|text|receipt)/.test(line))).toEqual([
      "goal: Φτιάξε το x",
      "text: Ένα.",
      "receipt: succeeded",
      "goal: Μετά γράψε δύο",
      "text: Δύο.",
      "receipt: succeeded",
    ]);
    expect(at.view.waiting).toEqual([]);
  });

  it("can be taken back as long as nobody has read them", async () => {
    const at = await opened([bash("touch x"), says(text("Ένα."))]);
    const task = at.desk.submit("Φτιάξε το x");
    await at.asks();
    await at.desk.queue("όχι αυτό");
    await at.desk.submit("/back");
    expect(at.givenBack).toEqual(["όχι αυτό"]);
    expect(at.view.waiting).toEqual([]);
    at.answers(true);
    await task;
    expect(at.of("receipt")).toHaveLength(1);
  });
});

describe("a stop", () => {
  it("ends the task with a receipt, and what waits begins only when somebody says so", async () => {
    const at = await opened([bash("touch x"), says(text("Το επόμενο."))]);
    const task = at.desk.submit("Φτιάξε το x");
    await at.asks();
    await at.desk.queue("Το επόμενο");
    expect(at.desk.stop()).toBe("stops");
    expect(at.desk.stop()).toBe("leave");
    await task;
    expect(existsSync(shop.inProject("x"))).toBe(false);
    expect(at.of("receipt")[0]?.receipt.terminal_state).toBe("cancelled");
    expect(at.lines.at(-1)).toContain("/next begins it");
    expect(at.desk.stop()).toBe("nothing");
    await at.desk.submit("/next");
    expect(at.lines).toContain("text: Το επόμενο.");
  });
});

describe("an end that is not smooth", () => {
  it("has its receipt also when nobody can say what was changed", async () => {
    const at = await opened([bash("touch x"), says(text("–"))]);
    const task = at.desk.submit("Φτιάξε το x");
    await at.asks();
    writeFileSync(shop.inProject(".git/config"), "[αυτό δεν είναι ρύθμιση\n");
    at.desk.stop();
    await task;
    const why = "fatal: bad config line 1 in file .git/config";
    expect(at.lines.slice(-3)).toEqual([
      `note: what was changed cannot be shown: ${why}`,
      "receipt: cancelled",
      `note: ${why} (ERR_INTERNAL)`,
    ]);
  });

  it("asks a command to stop once, and then lets the person leave", async () => {
    const at = await opened([says(text("–"))]);
    const { promise, resolve } = Promise.withResolvers<void>();
    let isAsked = false;
    const command = at.desk.command((stop) => {
      stop.addEventListener("abort", () => {
        isAsked = true;
      });
      return promise;
    });
    expect(at.desk.stop()).toBe("stops");
    expect(isAsked).toBe(true);
    expect(at.desk.stop()).toBe("leave");
    resolve();
    await command;
  });
});

describe("words that are sent as the screen closes", () => {
  it.each(["submit", "queue"] as const)(
    "are written down before it is closed, by %s",
    async (way) => {
      await shop.scene([says(text("Αρχίζω."), text(" Ποτέ.", 1))], {
        sleep: () => new Promise<void>(() => undefined),
      });
      const at = await again();
      await at.desk.submit("/background");
      const task = at.desk.submit("Δούλεψε πολύ");
      await until(() => at.lines.includes("text: Αρχίζω."));
      // Enter, and Ctrl-D at once.
      const sent = at.desk[way]("και τρέξε τις δοκιμές");
      await at.desk.close(20_000);
      await at.kernel.close();
      await Promise.all([sent, task]);
      expect(at.givenBack).toEqual([]);
      const target = `session/${at.desk.sessionId}`;
      const waiting = await shop.at.system.call("ledger.outbox_pending", { target, limit: 9 });
      expect(JSON.stringify(waiting)).toContain("και τρέξε τις δοκιμές");
      const run_id = at.view.runId ?? "";
      await shop.at.owner.call("run.cancel", { command_id: randomUUID(), run_id });
    },
  );
});

describe("a task in the background", () => {
  it("is followed here, asks here, and goes on when the screen is closed", async () => {
    const at = await opened([bash("touch x"), says(text("Έγινε."))]);
    await at.desk.submit("/background");
    void at.desk.submit("Φτιάξε το x");
    expect(await at.asks()).toContain("command: touch x");
    expect(at.desk.place?.isBackground).toBe(true);
    const runId = at.desk.runInSight;
    expect(await at.desk.close(1_000)).toBe(true);
    await until(() => at.desk.task === null);
    const { state } = await shop.at.system.call("run.get", { run_id: runId });
    expect(state).not.toBe("cancelled");

    const later = await again();
    expect(later.desk.facts?.kernel).toMatchObject({ questions: [{}], open: [{ run_id: runId }] });
    const watching = later.desk.submit(`/watch ${runId}`);
    await later.asks();
    later.answers(true);
    await watching;
    expect(existsSync(shop.inProject("x"))).toBe(true);
    expect(later.lines).toEqual([
      "goal: Φτιάξε το x",
      "call: bash: touch x done",
      "text: Έγινε.",
      "receipt: succeeded",
    ]);
  });

  it("shows what it has changed, as one that works here", async () => {
    const at = await opened([writes("b.txt", "δύο\n"), says(text("Έγινε."))]);
    writeFileSync(shop.inProject("a.txt"), "του ανθρώπου\n");
    await at.desk.submit("/background");
    await at.desk.submit("/mode accept-edits");
    await at.desk.submit("Γράψε το b.txt");
    expect(at.lines.filter((line) => /^(changes|receipt)/.test(line))).toEqual([
      "changes: b.txt new",
      "receipt: succeeded",
    ]);
  });
});

describe("a conversation", () => {
  it("is opened again with all that was said, also words from the way", async () => {
    const at = await opened([bash("touch x"), says(text("Ένα.")), says(text("Δύο."))]);
    const task = at.desk.submit("Φτιάξε το x");
    await at.asks();
    await at.desk.submit("με προσοχή");
    at.answers(true);
    await task;
    const sessionId = at.desk.sessionId ?? "";
    const later = await again({}, sessionId.slice(0, 20));
    expect(later.lines).toEqual([
      "goal: Φτιάξε το x",
      "call: bash: touch x done",
      "steer: με προσοχή",
      "text: Ένα.",
      "receipt: succeeded",
    ]);
    await later.desk.submit("Και δεύτερο");
    expect(later.desk.sessionId).toBe(sessionId);
    expect(later.lines).toContain("text: Δύο.");
  });

  it("is forked from a run, and the first one stays as it was", async () => {
    const at = await opened([says(text("Ένα.")), says(text("Αλλιώς."))]);
    await at.desk.submit("Πρώτο");
    const first = at.desk.sessionId;
    await at.desk.submit("/fork");
    expect(at.desk.sessionId).not.toBe(first);
    expect(at.lines.join("\n")).toContain("a conversation of its own, from turn 1");
    await at.desk.submit("Άλλος δρόμος");
    expect(at.lines).toContain("text: Αλλιώς.");
    await at.desk.submit("/new");
    expect([at.desk.sessionId, at.lines]).toEqual([null, []]);
  });
});

describe("the commands of the line", () => {
  it("answer with what the command line says, about the run on the screen", async () => {
    const at = await opened([says(text("Ένα."))]);
    await at.desk.submit("Πρώτο");
    const id = at.view.runId ?? "";
    await at.desk.submit("/runs");
    await at.desk.submit("/review");
    await at.desk.submit("/plan");
    const [runs, review, plan] = at.of("page");
    expect(runs?.text).toContain("Πρώτο");
    expect(review?.text).toContain("Πρώτο");
    expect(plan?.text).toContain("Πρώτο");
    expect((await shop.cli(["review", id])).out).toContain(review?.text.split("\n")[0] ?? "–");
    await at.desk.submit("/review nothing-like-this");
    expect(at.lines.at(-1)).toMatch(/^note: /);
    await at.desk.submit("/quit");
    expect(at.isLeft).toBe(true);
  });

  it("change what the next task may do, and refuse what does not exist", async () => {
    const at = await opened([says(text("–"))]);
    for (const line of [
      "/mode everything",
      "/budget huge",
      "/background maybe",
      "/model no/such",
    ]) {
      await at.desk.submit(line);
      expect(at.lines.at(-1)).toMatch(/not "|there is no|no provider|unknown/i);
    }
    expect(at.desk.facts).toMatchObject({ mode: "ask", isBackground: false });
    expect(at.desk.facts?.model?.name).toBe("replay/replay-model");
    await at.desk.submit("/budget small");
    expect(at.desk.facts?.caps.max_turns).toBe(20);
    expect(at.desk.caps.max_turns).toBe(20);
    // The numbers beside a run that has ended are about its own limits.
    await at.desk.submit("Κάτι");
    await at.desk.submit("/budget large");
    expect(at.desk.caps.max_turns).toBe(20);
    expect(at.desk.facts?.caps.max_turns).toBeGreaterThan(20);
  });
});

describe("another project", () => {
  it("is named in the line, also from the folder of all projects", async () => {
    const at = await opened([says(text("Ένα."))], { folder: shop.env.HOME });
    expect(at.desk.facts?.project).toBeNull();
    await at.desk.submit("Κάτι");
    expect(at.givenBack).toEqual(["Κάτι"]);
    expect(at.lines.at(-1)).toContain("or name it with /project");
    await at.desk.submit("/project /nowhere");
    expect(at.lines.at(-1)).toContain("/nowhere is no folder");
    expect(at.desk.facts?.project).toBeNull();
    await at.desk.submit(`/project ${shop.root}`);
    expect(at.desk.facts?.project?.ref.root).toBe(shop.root);
    await at.desk.submit("Κάτι");
    expect(at.lines).toContain("text: Ένα.");
    const { sessionId } = at.desk;

    // A conversation belongs to its project, so a wrong name ends none and a right one begins another.
    await at.desk.submit("/project ..");
    expect(at.lines.at(-1)).toContain("is not one project");
    expect(at.desk.sessionId).toBe(sessionId);
    await at.desk.submit("/project .");
    expect(at.desk.sessionId).toBeNull();
    expect(at.lines).toEqual([expect.stringContaining("the next tasks are for")]);
  });
});

describe("without a model", () => {
  it("starts no kernel and says what is missing", async () => {
    await shop.scene([says(text("–"))]);
    shop.models({ default: null, providers: [] });
    const at = await again();
    expect(at.desk.facts).toMatchObject({ model: null, kernel: null });
    await at.desk.submit("Γράψε κάτι");
    expect(at.givenBack).toEqual(["Γράψε κάτι"]);
    expect(at.lines.at(-1)).toContain("nothing has begun");
  });
});

describe("/tree", () => {
  it("says where the conversation forked or went back, with the way on from it, and goes one way until then", async () => {
    const at = await opened([says(text("Ένα.")), says(text("Αλλιώς."))]);
    await at.desk.submit("Πρώτο");
    const session = at.desk.sessionId ?? "";
    await at.desk.submit("/tree");
    expect(at.lines.at(-1)).toBe(
      "note: No place where it forked or went back: the conversation goes one way.",
    );
    // A way on from the first words of the person, written as the terminal writes it when it goes back.
    const tree = await new SessionTrees(shop.at.system).read(session);
    const first = tree.nodes.find(({ entry }) => entry.role === "user");
    if (first === undefined) throw new Error("the conversation has no words of the person");
    const { project_id } = await shop.at.system.call("ledger.session_get", { session_id: session });
    await shop.at.system.call("ledger.append_entry", {
      session_id: session,
      parent_entry_id: first.entry.entry_id,
      turn_index: first.entry.turn_index,
      role: "user",
      body: "Αλλιώς",
      project_id,
    });
    await at.desk.submit("/tree");
    expect(at.lines.at(-1)).toBe(
      `note: turn ${first.entry.turn_index}: 2 ways from here. To go on from here: ${BRAND.command} fork ${first.run_id} --turn ${first.entry.turn_index}`,
    );
  });
});

describe("two terminals of one person", () => {
  it("keep what the other one remembers in the same moment", async () => {
    const [one, other] = [await opened([says(text("Ναι."))]), await again()];
    const kept = () => readTerminalSettings(shop.at.home);
    for (const [level, vim] of [
      ["more", true],
      ["less", false],
      ["more", true],
    ] as const) {
      await Promise.all([
        one.desk.submit(`/details ${level}`),
        other.desk.submit(`/vim ${vim ? "on" : "off"}`),
      ]);
      expect(await kept()).toMatchObject({ details: level, vim });
    }
  });
});
