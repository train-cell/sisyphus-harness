/**
 * "Show me once" at the terminal (plan §9.2): from recorded events to a skill on probation, with a played person, the real kernel and the real
 * memory program. No screen is looked at: the recorder of macOS stays off here, and nothing starts it.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND, KernelClient } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { kernelBinary } from "../../protocol/test/client/support/real-kernel.ts";
import {
  click,
  END,
  events,
  fileOf,
  HEADER,
  inApp,
  recorded,
  textOf,
} from "../../runtime/test/record/support.ts";
import { closeReplays, says, text as textPart } from "../../runtime/test/support/replay.ts";
import { STOP_LOCK, takeLock } from "../src/daemon/lock.ts";
import { serve } from "../src/daemon/serve.ts";
import { flat } from "./support/team.ts";
import { Workshop } from "./support/workshop.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let shop: Workshop;
const growth = (growth_enabled: boolean) =>
  shop.at.owner.call("guards.set_killswitch", { growth_enabled, evolution_enabled: true });
beforeEach(async () => {
  shop = await Workshop.open();
  await growth(true);
});
afterEach(async () => {
  await shop.close();
  await closeReplays();
});

const folder = () => join(shop.at.home, "recordings");
const kept = () => (existsSync(folder()) ? readdirSync(folder()) : []);
const skills = async () =>
  (await shop.at.owner.call("store.list_artifacts", {})).items.filter(({ artifact_id }) =>
    artifact_id.startsWith("skill.shown-"),
  );
const GREEK = { env: { LANG: "el_GR.UTF-8" } };
const around = (replies: readonly (readonly [string, string])[], extra: object = {}) => ({
  ...{ isTerminal: true, columns: 200, replies },
  env: { ...shop.env, ...extra },
});
const ASK = "? for help:";
const ASK_EL = "? για βοήθεια:";

describe("learn show", () => {
  it("lets the person change the steps, shows the whole text, and keeps exactly this after the yes", async () => {
    const replies = [
      [ASK, "?"],
      [ASK, "blah"],
      [ASK, "title Export the report of a week"],
      [ASK, "end The report lies in Downloads"],
      ["How does one make sure of that?", "Open the folder Downloads"],
      [ASK, "y"],
      ["Keep exactly this?", "n"],
      [ASK, "y"],
      ["Keep exactly this?", "y"],
    ] as const;
    const said = await shop.cli(
      ["learn", "show", "--from", recorded("report-en")],
      around(replies),
    );
    expect(said.exit, flat(said)).toBe(0);
    expect(said.err).toContain("this text is another one each time, wherever it stands");
    expect(said.err).toContain("I do not understand that.");
    // After the no to the text the list stood there again, and only the second question was answered with a yes.
    expect(said.err.split("Keep exactly this?")).toHaveLength(3);
    const [skill, ...more] = await skills();
    expect(more).toEqual([]);
    // On probation: it is in the store, and in no use.
    expect(skill?.current_sha256 ?? null).toBeNull();
    const [path = ""] = /\S+\/SKILL\.md/.exec(said.out) ?? [];
    expect(path).toContain(join("store/artifacts", skill?.artifact_id ?? "none", "versions"));
    const text = readFileSync(path, "utf8");
    expect(text).toContain("# Export the report of a week");
    expect(text).toContain("The report lies in Downloads");
    expect(text).toContain("Open the folder Downloads");
    // The person has seen every line of it before the yes.
    for (const line of text.split("\n")) expect(said.err).toContain(line);
    expect(said.err).not.toContain("never-keep-this");
    expect(kept()).toEqual([]);
    // Nobody is told that something will compare it, as long as nothing does.
    expect(flat(said)).toContain("It is in no use, and no assistant reads it.");
    expect(said.out).not.toContain("learn yes");

    // Whoever does not want to wait takes it as a skill of their own, and the next task there has it in its list.
    const take = /mkdir -p .* && cp .*/.exec(said.out)?.[0] ?? "";
    await shop.scene([says(textPart("Εντάξει."))]);
    execFileSync("/bin/sh", ["-c", take], { cwd: shop.root });
    const { player } = await shop.modelSays([says(textPart("Εντάξει."))]);
    expect((await shop.cli(["run", "Where does the report go?", "--json"])).exit).toBe(0);
    const [system] = player.requests[0]?.request.messages ?? [];
    const name = /name: "(.+)"/.exec(text)?.[1] ?? "none";
    expect(system?.text).toContain(`(read .agents/skills/${name}/SKILL.md first)`);
    const own = shop.inProject(`.agents/skills/${name}/SKILL.md`);
    expect(readFileSync(own, "utf8")).toBe(text);
    // Typed a second time it takes nothing away that the person has written there meanwhile: `cp` asks first, and here nobody answers.
    writeFileSync(own, "του ανθρώπου\n");
    spawnSync("/bin/sh", ["-c", take], { cwd: shop.root, stdio: "ignore" });
    expect(readFileSync(own, "utf8")).toBe("του ανθρώπου\n");
  });

  it("speaks Greek, and forgets everything after a no", async () => {
    const said = await shop.cli(
      ["learn", "show", "--from", recorded("invoice-el")],
      around([[ASK_EL, "ο"]], GREEK.env),
    );
    expect(said.exit, flat(said)).toBe(0);
    expect(said.err).toContain("Στείλε τιμολόγιο");
    expect(said.out).toContain("Ξεχάστηκε. Δεν έμεινε τίποτα από την καταγραφή.");
    expect([kept(), await skills()]).toEqual([[], []]);
  });

  it("asks which steps belong to the skill when two things were done in one go", async () => {
    const file = join(shop.at.home, "mixed.jsonl");
    const steps = [
      ...inApp("Invoices", "New"),
      click("New"),
      ...inApp("Music", "Songs"),
      click("Play"),
      ...inApp("Invoices", "New"),
      { type: "file", action: "save", path: "~/out/invoice.pdf" } as const,
      ...inApp("Music", "Songs"),
      click("Louder"),
    ];
    writeFileSync(file, fileOf(HEADER, events(...steps, END)));
    const replies = [
      ["The rest is forgotten:", "7"],
      ["The rest is forgotten:", "1"],
      // Something is still missing, so this yes keeps nothing.
      [ASK, "y"],
      [ASK, "title Make an invoice"],
      [ASK, "y"],
      ["Keep exactly this?", "y"],
    ] as const;
    const said = await shop.cli(["learn", "show", "--from", file], around(replies));
    expect(said.exit, flat(said)).toBe(0);
    expect(said.err).toContain("what it is for: title TEXT");
    expect(said.err).toContain("It cannot be kept yet.");
    const seen = said.err.slice(said.err.indexOf("letter by letter"));
    expect(seen).toContain("invoice.pdf");
    expect(seen).not.toContain("Louder");
    expect(await skills()).toHaveLength(1);
  });

  it("shows a program the steps, and keeps nothing where nobody can say yes", async () => {
    const command = ["learn", "show", "--from", recorded("report-en")];
    const read = await shop.cli([...command, "--json"]);
    expect(read.exit).toBe(3);
    const { stored, review } = read.json() as { stored: null; review: { draft: object } };
    expect(stored).toBeNull();
    expect(review.draft).toMatchObject({ title: "Export the weekly report" });
    const plain = await shop.cli(command);
    expect(plain.exit).toBe(3);
    expect(plain.err).toContain("Go to the application");
    expect(flat(plain)).toContain("only you can say what is kept");
    expect([kept(), await skills()]).toEqual([[], []]);
  });

  it("records no screen before the person has switched it on, and says how", async () => {
    const closed = await shop.cli(["learn", "show", "Send", "a", "bill"], around([]));
    expect(closed.exit).toBe(6);
    expect(flat(closed)).toContain(`${BRAND.command} flags set record.screen on`);
    const nameless = await shop.cli(["learn", "show"], around([]));
    expect(nameless.exit).toBe(2);
    expect(flat(nameless)).toContain("say what you are going to show");
    expect(kept()).toEqual([]);
    const listed = await shop.cli(["flags", "record"]);
    expect(listed.out).toContain("record.screen");
  });

  it("says before any work that nothing could be kept, and that a file has no events in it", async () => {
    const strange = join(shop.at.home, "strange.jsonl");
    writeFileSync(strange, "no events\n");
    const wrong = await shop.cli(["learn", "show", "--from", strange], around([]));
    expect([wrong.exit, flat(wrong)]).toEqual([
      2,
      expect.stringContaining("cannot be read as recorded events"),
    ]);
    await growth(false);
    const shut = await shop.cli(["learn", "show", "--from", recorded("report-en")], around([]));
    expect([shut.exit, flat(shut)]).toEqual([
      2,
      expect.stringContaining(`${BRAND.command} learn on`),
    ]);
    expect(kept()).toEqual([]);
  });
});

/** A recording of the screen about which nobody has decided. */
function left(id: string, hoursAgo: number): string {
  mkdirSync(folder(), { recursive: true, mode: 0o700 });
  const [first = "", ...events] = textOf("report-en").split("\n");
  const started_at = new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  const header = { ...JSON.parse(first), recording_id: id, started_at };
  const path = join(folder(), `${id}.jsonl`);
  writeFileSync(path, [JSON.stringify(header), ...events].join("\n"), { mode: 0o600 });
  return path;
}

describe("a recording about which nobody has decided", () => {
  it("goes after a day with the next command, whatever that one does", async () => {
    const old = left("rec-old", 25);
    const young = left("rec-young", 23);
    const listed = await shop.cli(["history"]);
    expect(listed.exit, flat(listed)).toBe(0);
    expect([existsSync(old), existsSync(young)]).toEqual([false, true]);
  });

  it("goes while the lasting program runs, also when nobody uses a command", async () => {
    const old = left("rec-old", 25);
    const young = left("rec-young", 23);
    process.env.HARNESS_KERNEL_BIN = kernelBinary();
    const connect = () => KernelClient.connect({ appHome: shop.at.home, as: "system" });
    const [connection, stopper] = [await connect(), await connect()];
    const running = serve(connection, shop.at.home, { lookMs: 20, project: shop.at.home });
    await expect.poll(() => existsSync(old), { timeout: 60_000 }).toBe(false);
    expect(existsSync(young)).toBe(true);
    await takeLock(stopper, STOP_LOCK, "test-stop");
    expect(await running).toBe("stopped");
    stopper.close();
    connection.close();
  });

  it("stays when a program has asked for it, because nobody has another copy of a screen", async () => {
    left("rec-young", 1);
    const command = ["learn", "show", "--go-on", "rec-young"];
    const read = await shop.cli([...command, "--json"]);
    expect(read.exit, flat(read)).toBe(3);
    expect(read.json()).toMatchObject({
      ...{ stored: null, review: { draft: { recording_id: "rec-young" } } },
    });
    const plain = await shop.cli(command);
    expect(plain.exit, flat(plain)).toBe(3);
    expect(kept()).toEqual(["rec-young.jsonl"]);
  });

  it("can be gone on with, and stays when the person leaves again", async () => {
    left("rec-young", 1);
    const stop = new AbortController();
    const leave = () => {
      stop.abort();
      return "";
    };
    const leaves = { ...around([]), interrupted: stop.signal, replies: [[ASK, leave] as const] };
    const away = await shop.cli(["learn", "show", "--go-on", "rec-young"], leaves);
    expect(away.exit).toBe(130);
    expect(kept()).toEqual(["rec-young.jsonl"]);
    const replies = [
      [ASK, "y"],
      ["Keep exactly this?", "y"],
    ] as const;
    const said = await shop.cli(["learn", "show", "--go-on", "rec-young"], around(replies));
    expect(said.exit, flat(said)).toBe(0);
    expect(await skills()).toHaveLength(1);
    expect(kept()).toEqual([]);
  });
});
