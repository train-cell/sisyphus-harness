/**
 * Helpers that somebody has described in a file (plan §8.3): the list, the yes to one of a project, `@NAME` and the tool `helper`. The command line,
 * the kernel and the agents are the real ones. stands in: the replay server, for real models, which would cost money.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ReplayServer } from "@harness/testkit";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  replay,
  says,
  text,
} from "../../runtime/test/support/replay.ts";
import { cutOff } from "./support/cut-off.ts";
import { flat, runsIn } from "./support/team.ts";
import { many, twoModels } from "./support/two-models.ts";
import { needsYes, Workshop } from "./support/workshop.ts";
import { Opened, until } from "./tui/support/desk.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Έτοιμο."))]);
  expect((await shop.cli(["flags", "set", "tools.helper", "on"])).exit).toBe(0);
});
beforeEach(() => {
  rmSync(join(shop.at.home, "config/agents"), { recursive: true, force: true });
  rmSync(join(shop.at.home, "config/agents.json"), { force: true });
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

const write = (path: string, content: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};
const helper = (head: readonly string[], body = "Κοίτα μόνο τα ονόματα των αρχείων.") =>
  `---\n${["description: Looks at names.", ...head].join("\n")}\n---\n${body}\n`;
const own = (name: string, content: string) =>
  write(join(shop.at.home, "config/agents", `${name}.md`), content);
const ofProject = (name: string, content: string, folder = ".agents/agents") =>
  write(shop.inProject(`${folder}/${name}.md`), content);
interface Listed {
  readonly id: string;
  readonly state: string;
  readonly from: string;
  readonly problem: string | null;
  readonly tools: string[] | null;
  readonly unknown_tools: string[];
  readonly model: string | null;
}
const listed = async (): Promise<Listed[]> =>
  ((await shop.cli(["agents", "--json"])).json() as { agents: Listed[] }).agents;
const DONE = says(text("Εντάξει."));
const heard = (server: ReplayServer, at: number): string =>
  (server.player.requests[at]?.request.messages ?? []).map((one) => one.text).join("\n");
const toolsOf = (server: ReplayServer, at: number): string[] =>
  (server.player.requests[at]?.request.tools ?? []).map(({ name }) => name);
const definitionIn = (server: ReplayServer, at: number) =>
  JSON.stringify(server.player.requests[at]?.request.tools?.find(({ name }) => name === "helper"));
/** A model on another computer, which costs money. Nobody answers there, and there is no key for it. */
const farModel = (routing: object = {}) => {
  const file = JSON.parse(readFileSync(join(shop.at.home, "config/models.json"), "utf8"));
  const price = { input_per_mtok: 1, cached_input_per_mtok: 0.1, output_per_mtok: 5 };
  file.providers.push({
    ...{ id: "far", dialect: "openai", base_url: "https://models.example/v1", secret: "far.key" },
    models: [{ id: "big", price: { ...price, as_of: "2026-12-01" } }],
  });
  shop.models({ ...file, routing: { ...file.routing, ...routing } });
};
const newest = async () => {
  const { run_id } = (await runsIn(shop)).findLast((run) => run.parent_run_id === null) ?? {};
  return shop.at.system.call("run.get", { run_id: run_id ?? "" });
};

describe("agents", () => {
  it("lists yours and those of the project, and says what is wrong with one", async () => {
    await shop.scene([DONE]);
    own("ονόματα", helper(["tools: [Read, Glob, WebFetch]", "effort: high"]));
    own("no-model", helper(["model: nobody/nothing"]));
    own("no-tools", helper(["tools: WebFetch"]));
    own("no-effort", helper(["effort: heroic"]));
    own("twice", helper([], "One."));
    ofProject("twice", helper([], "Two."));
    ofProject("same", helper([]));
    ofProject("same", helper([]), ".claude/agents");
    ofProject("differ", helper([], "One."));
    ofProject("differ", helper([], "Two."), ".claude/agents");
    const all = await listed();
    const of = (id: string) =>
      all.filter((one) => one.id === id).map(({ from, state, problem }) => [from, state, problem]);
    expect(all.find(({ id }) => id === "ονόματα")).toMatchObject({
      ...{ from: "own", state: "ready", tools: ["read", "search"], problem: null },
      unknown_tools: ["WebFetch"],
    });
    expect(of("no-model")).toEqual([
      ["own", "broken", expect.stringContaining('no model "nobody/nothing"')],
    ]);
    expect(of("no-tools")).toEqual([["own", "broken", expect.stringContaining("no tool")]]);
    expect(of("no-effort")).toEqual([["own", "broken", expect.stringContaining("no effort")]]);
    expect(of("twice")).toEqual([
      ["own", "ready", null],
      ["project", "broken", expect.stringContaining("yours counts")],
    ]);
    expect(of("same")).toEqual([["project", "off", null]]);
    expect(of("differ")).toHaveLength(2);
    for (const [, state, problem] of of("differ"))
      expect([state, problem]).toEqual(["broken", expect.stringContaining("has this name too")]);

    const greek = await shop.cli(["agents"], {
      env: { ...shop.env, LANG: "el_GR.UTF-8" },
      ...{ isTerminal: true, columns: 40 },
    });
    expect(greek.exit).toBe(0);
    expect(flat(greek)).toContain("περιμένει το ναι σου");
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the colors of a terminal take no place
    for (const line of greek.out.replaceAll(/\u001b\[[0-9;]*m/gu, "").split("\n"))
      expect([...line].length, line).toBeLessThanOrEqual(40);
  });

  it("lets one of a project work only after a yes to exactly its text", async () => {
    const server = await shop.scene([DONE]);
    ofProject("names", helper(["tools: read"], "Κοίτα τα ονόματα.\u202e"));
    const call_it = () => shop.cli(["run", "@names δες το έργο"]);
    const early = await call_it();
    expect([early.exit, flat(early)]).toEqual([2, expect.stringContaining("agents approve names")]);
    const nobody = await shop.cli(["agents", "approve", "names"]);
    expect([nobody.exit, nobody.err]).toEqual([3, expect.stringContaining("--yes")]);
    // The whole text stands above the question, also a sign that nobody would see.
    expect(nobody.err).toContain("Κοίτα τα ονόματα.");
    expect(nobody.err).toContain("U+202E");
    expect(nobody.err).toContain("tools: tools read");
    const no = await shop.cli(["agents", "approve", "names"], { isTerminal: true, input: "n\n" });
    expect(no.exit).toBe(3);
    expect((await listed())[0]?.state).toBe("off");

    const yes = await shop.cli(["agents", "approve", "names", "--yes"]);
    expect(yes.exit, yes.err).toBe(0);
    expect((await listed())[0]?.state).toBe("ready");
    expect((await call_it()).exit).toBe(0);
    expect(server.player.requests).toHaveLength(1);

    ofProject("names", helper(["tools: read"], "Κοίτα και τα κλειδιά."));
    const later = await call_it();
    expect([later.exit, flat(later)]).toEqual([2, expect.stringContaining("another one than")]);
    expect((await listed())[0]?.state).toBe("changed");
    expect((await shop.cli(["agents", "approve", "names", "--yes"])).exit).toBe(0);
    expect((await shop.cli(["agents", "withdraw", "names"])).exit).toBe(0);
    expect((await listed())[0]?.state).toBe("off");

    // The same text in another project has no yes.
    expect((await shop.cli(["agents", "approve", "names", "--yes"])).exit).toBe(0);
    await shop.scene([DONE]);
    ofProject("names", helper(["tools: read"], "Κοίτα και τα κλειδιά."));
    expect((await listed())[0]?.state).toBe("off");
  });

  it("says so when nobody knows what you have allowed, and gives nobody a yes then", async () => {
    await shop.scene([DONE]);
    ofProject("names", helper([]));
    write(join(shop.at.home, "config/agents.json"), "{");
    const said = await shop.cli(["run", "@names δες"]);
    expect(said.exit).not.toBe(0);
    expect(said.err).toContain("config/agents.json cannot be read");
  });
});

describe("@NAME at the beginning of a task", () => {
  it("gives it to exactly this helper: its words, and only its tools", async () => {
    const server = await shop.scene([DONE]);
    own("reader", helper(["tools: read, search"]));
    const ran = await shop.cli(["run", "@reader δες το έργο", "--mode", "accept-edits"]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(heard(server, 0)).toContain("@reader δες το έργο");
    expect(heard(server, 0)).toContain("Κοίτα μόνο τα ονόματα των αρχείων.");
    expect(toolsOf(server, 0)).toContain("read");
    for (const name of ["bash", "edit", "write", "helper"])
      expect(toolsOf(server, 0)).not.toContain(name);
    const { contract } = await newest();
    expect(contract.tool_classes).not.toContain("shell");
    expect(contract.tool_classes).not.toContain("edit");
  });

  it("never gives it more than the person allows, and a file with the name of a helper is named", async () => {
    const server = await shop.scene([DONE]);
    own("writer", helper(["tools: read, write, bash"]));
    writeFileSync(shop.inProject("writer"), "ένα αρχείο\n");
    const words = ["run", "@writer γράψε", "--mode", "accept-edits", "--tools", "read"];
    const ran = await shop.cli(words);
    expect(ran.exit, flat(ran)).toBe(0);
    expect(flat(ran)).toContain("The file of this name is @./writer");
    for (const name of ["bash", "write"]) expect(toolsOf(server, 0)).not.toContain(name);
    expect((await newest()).contract.tool_classes).not.toContain("shell");
    const alone = await shop.cli(["run", "@writer", "--mode", "accept-edits"]);
    expect([alone.exit, flat(alone)]).toEqual([
      2,
      expect.stringContaining("say what writer should do"),
    ]);
    const many = await shop.cli(["run", "@writer γράψε", "--plan-first"]);
    expect([many.exit, flat(many)]).toEqual([2, expect.stringContaining("does the task alone")]);
  });

  it("leaves a word with @ a file where no helper has the name, and with --no-attachments", async () => {
    const server = await shop.scene([DONE, DONE]);
    own("a", helper([], "ΜΟΝΟ ΓΙΑ ΤΟΝ ΒΟΗΘΟ"));
    expect((await shop.cli(["run", "@a.txt τι γράφει;"])).exit).toBe(0);
    expect(heard(server, 0)).toContain("Attached by the person");
    expect((await shop.cli(["run", "@a δες", "--no-attachments"])).exit).toBe(0);
    for (const at of [0, 1]) expect(heard(server, at)).not.toContain("ΜΟΝΟ ΓΙΑ ΤΟΝ ΒΟΗΘΟ");
  });

  it("works with its own model, and the conversation goes on with the usual one", async () => {
    const { small, large } = await twoModels(shop, [DONE], [DONE, DONE], {});
    own("big", helper(["model: large/replay-model"]));
    expect((await shop.cli(["run", "@big σκέψου το"])).exit).toBe(0);
    expect([small.player.requests.length, large.player.requests.length]).toEqual([0, 1]);
    const next = await shop.cli(["run", "--continue", "Και τώρα εσύ"]);
    expect(next.exit, flat(next)).toBe(0);
    expect([small.player.requests.length, large.player.requests.length]).toEqual([1, 1]);
    expect(heard(small, 0)).toContain("Εντάξει.");
    // What the person types counts more than the file.
    expect((await shop.cli(["run", "@big ξανά", "-m", "plan"])).exit).toBe(0);
    expect(large.player.requests).toHaveLength(2);
  });

  it("goes on with the usual one also when the task was cut off, and is gone on with in the interface", async () => {
    const { small, large } = await twoModels(shop, [DONE], [needsYes(), DONE, DONE], {});
    own("big", helper(["model: large/replay-model"]));
    const run_id = await cutOff(shop, "@big σκέψου το");
    const at = new Opened(shop);
    try {
      await at.desk.open(undefined);
      const goesOn = at.desk.submit(`/resume ${run_id}`);
      await until(() => at.question !== null || at.of("receipt").length === 1, 60_000);
      at.answers(true);
      await goesOn;
      await until(() => at.of("receipt").length === 1);
      expect(at.desk.choices.last).toMatchObject({ model: "small/replay-model" });
      const asked = large.player.requests.length;
      await at.desk.submit("Και τώρα εσύ");
      await until(() => at.of("receipt").length === 2);
      expect([small.player.requests.length, large.player.requests.length]).toEqual([1, asked]);
    } finally {
      await at.desk.close(5_000);
      await at.kernel.close();
    }
  });

  it("takes nothing of a conversation of this computer to a model on another one by its name alone", async () => {
    await shop.scene([DONE]);
    const file = JSON.parse(readFileSync(join(shop.at.home, "config/models.json"), "utf8"));
    const price = { input_per_mtok: 1, cached_input_per_mtok: 0.1, output_per_mtok: 5 };
    file.providers.push({
      ...{ id: "far", dialect: "openai", base_url: "https://models.example/v1", secret: "far.key" },
      models: [{ id: "big", price: { ...price, as_of: "2026-12-01" } }],
    });
    shop.models(file);
    own("away", helper(["model: far/big"]));
    expect((await shop.cli(["run", "Ένα μυστικό"])).exit).toBe(0);
    const said = await shop.cli(["run", "--continue", "@away δες το"]);
    expect([said.exit, flat(said)]).toEqual([2, expect.stringContaining("on another computer")]);
  });

  it("does not take it there either because an advisor or a helper of the task before could be asked there", async () => {
    const { small } = await twoModels(shop, [DONE, DONE, needsYes(), DONE, DONE], []);
    farModel({ models: ["small/replay-model"], advisor: "far/big", local_only: false });
    own("away", helper(["model: far/big"]));
    expect((await shop.cli(["run", "Ένα μυστικό"])).exit).toBe(0);
    expect((await newest()).contract.privacy.local_only).toBe(false);
    const refused = async () => {
      const said = await shop.cli(["run", "--continue", "@away δες το"]);
      expect([said.exit, flat(said)]).toEqual([2, expect.stringContaining("on another computer")]);
    };
    await refused();
    // Whoever could be asked one question can be asked in the next task too, and the conversation stays here all the same.
    const next = await shop.cli(["run", "--continue", "Και μετά;"]);
    expect(next.exit, flat(next)).toBe(0);
    expect(toolsOf(small, 1)).toContain("advice");
    expect(definitionIn(small, 1)).toContain('"enum":["away"]');
    await refused();

    const at = new Opened(shop);
    try {
      await at.desk.open(undefined);
      const task = at.desk.submit("Ένα άλλο μυστικό");
      await at.asks();
      await at.desk.queue("Κι εσύ;");
      await at.desk.queue("@away δες το");
      at.answers(true);
      await task;
      await until(() => at.lines.some((line) => line.includes("on another computer")));
      expect(at.of("receipt")).toHaveLength(2);
      expect(toolsOf(small, 4)).toContain("advice");
    } finally {
      await at.desk.close(5_000);
      await at.kernel.close();
    }
  });

  it("knows that also after a run was cut off and somebody went on with it", async () => {
    await twoModels(shop, [needsYes(), DONE, DONE], []);
    farModel({ models: ["small/replay-model"], advisor: "far/big", local_only: false });
    own("away", helper(["model: far/big"]));
    await cutOff(shop, "Ένα μυστικό");
    const again = await shop.cli(["resume", "last"]);
    expect((await newest()).receipt, flat(again)).toBeDefined();
    const said = await shop.cli(["run", "--continue", "@away δες το"]);
    expect([said.exit, flat(said)]).toEqual([2, expect.stringContaining("on another computer")]);
  });

  it("does not take it to a server of this computer that hands the words on", async () => {
    await shop.scene([DONE, DONE]);
    const { server: cloud } = await replay("openai", [DONE], {}, { handsOnTo: "cloud.example" });
    const file = JSON.parse(readFileSync(join(shop.at.home, "config/models.json"), "utf8"));
    file.providers.push({
      ...{ id: "cloud", dialect: "openai", base_url: `${cloud.url}/v1` },
      models: [{ id: "replay-model", context_window: 64_000, max_output_tokens: 4_096 }],
    });
    shop.models(file);
    own("cloudy", helper(["model: cloud/replay-model"]));
    expect((await shop.cli(["run", "Ένα μυστικό"])).exit).toBe(0);
    const said = await shop.cli(["run", "--continue", "@cloudy δες το"]);
    expect([said.exit, flat(said)]).toEqual([2, expect.stringContaining("on another computer")]);
    const at = new Opened(shop);
    try {
      await at.desk.open(undefined);
      await at.desk.submit("Ένα άλλο μυστικό");
      await at.desk.submit("@cloudy δες το");
      expect(at.lines.join("\n")).toContain("on another computer");
    } finally {
      await at.desk.close(5_000);
      await at.kernel.close();
    }
    expect(cloud.player.requests).toHaveLength(0);
  });

  it("does one waiting task in the interface, and the next one is again for the usual model", async () => {
    const { small, large } = await twoModels(shop, [needsYes(), DONE, DONE], [DONE], {});
    own("big", helper(["model: large/replay-model", "tools: read"]));
    const at = new Opened(shop);
    try {
      await at.desk.open(undefined);
      const task = at.desk.submit("Πρώτα εσύ");
      await at.asks();
      await at.desk.queue("@big και μετά αυτός");
      await at.desk.queue("Τέλος πάλι εσύ");
      at.answers(true);
      await task;
      await until(() => at.of("receipt").length === 3);
      expect([small.player.requests.length, large.player.requests.length]).toEqual([3, 1]);
      expect(toolsOf(large, 0)).toContain("read");
      expect(toolsOf(large, 0)).not.toContain("bash");
      expect(heard(large, 0)).toContain("Κοίτα μόνο τα ονόματα των αρχείων.");
      expect(toolsOf(small, 2)).toContain("bash");
      expect(at.desk.choices.last).toMatchObject({ model: "small/replay-model" });
    } finally {
      await at.desk.close(5_000);
      await at.kernel.close();
    }
  });
});

describe("the tool helper", () => {
  const asks = (values: object) => calls(call("h1", "helper"), args(values));
  const definition = (server: ReplayServer) => definitionIn(server, 0);

  it("names those that may work, and the one that is chosen hears its instructions and has only its tools", async () => {
    const server = await shop.scene([
      asks({ question: "Ποια αρχεία;", name: "names" }),
      says(text("Μόνο το a.txt.")),
      DONE,
    ]);
    own("names", helper(["tools: read, edit, bash"], "ΜΟΝΟ ΟΝΟΜΑΤΑ"));
    ofProject("waiting", helper([], "ΔΕΝ ΕΓΚΡΙΘΗΚΕ"));
    const ran = await shop.cli(["run", "Ρώτα τον", "-m", "accept-edits", "--tools", "read"]);
    expect(ran.exit, flat(ran)).toBe(0);
    // Whoever may use only `read` has no helper either.
    expect(definition(server)).toBeUndefined();

    const second = await shop.scene([
      asks({ question: "Ποια αρχεία;", name: "names" }),
      says(text("Μόνο το a.txt.")),
      DONE,
    ]);
    ofProject("waiting", helper([], "ΔΕΝ ΕΓΚΡΙΘΗΚΕ"));
    const again = await shop.cli(["run", "Ρώτα τον", "-m", "accept-edits"]);
    expect(again.exit, flat(again)).toBe(0);
    expect(definition(second)).toContain('"enum":["names"]');
    expect(definition(second)).toContain("Looks at names.");
    expect(heard(second, 1)).toContain("ΜΟΝΟ ΟΝΟΜΑΤΑ");
    expect(toolsOf(second, 1)).toEqual(expect.arrayContaining(["read", "bash"]));
    // It only reads, whatever its file says.
    expect(toolsOf(second, 1)).not.toContain("edit");
    expect(heard(second, 2)).toContain("Μόνο το a.txt.");
    const runs = await runsIn(shop);
    const { contract } = await shop.at.system.call("run.get", {
      run_id: runs.findLast((run) => run.parent_run_id !== null)?.run_id ?? "",
    });
    expect(contract).toMatchObject({ mode: "plan", editable_scope: [] });
    expect(contract.goal).not.toContain("ΔΕΝ ΕΓΚΡΙΘΗΚΕ");
  });

  it("lets one answer with the model of its file, from the money of the run", async () => {
    const { small, large } = await twoModels(
      shop,
      [asks({ question: "Τι λες;", name: "big" }), DONE],
      [says(text("Γνώμη."))],
      {},
    );
    own("big", helper(["model: large/replay-model"]));
    const ran = await shop.cli(["run", "Ρώτα τον μεγάλο", "--max-tokens", "440000"]);
    expect(ran.exit, flat(ran)).toBe(0);
    expect([small.player.requests.length, large.player.requests.length]).toEqual([2, 1]);
    expect(flat(ran)).toContain("the helper big asks large/replay-model");
    const below = (await runsIn(shop)).findLast((run) => run.parent_run_id !== null);
    const { contract } = await shop.at.system.call("run.get", { run_id: below?.run_id ?? "" });
    expect(contract.caps.max_tokens).toBeLessThanOrEqual(110_000);
  });

  it("says before the run who can be asked on another computer, and what the task can cost at most", async () => {
    await twoModels(shop, many(DONE, 3), []);
    own("away", helper(["model: far/big"]));
    own("again", helper(["model: far/big"]));
    farModel({ models: ["small/replay-model"], local_only: false });
    const said = flat(await shop.cli(["run", "Κάτι", "--max-cost", "0.5"]));
    expect(said).toContain("the model may ask @again and @away, who work with far/big");
    expect(said).toContain("sent to models.example");
    expect(said).toContain("the whole task takes at most $0.50");
    // The kind of tool is not there, so nobody can be asked and nothing is opened.
    const plain = await shop.cli(["run", "Κάτι", "--tools", "read"]);
    expect(flat(plain)).not.toContain("far/big");
    expect((await newest()).contract.privacy).toEqual({
      ...{ local_only: true, allowed_providers: ["small"] },
    });
  });

  it("does not offer one whose model this run may not ask", async () => {
    const server = await shop.scene([DONE]);
    const file = JSON.parse(readFileSync(join(shop.at.home, "config/models.json"), "utf8"));
    const price = { input_per_mtok: 1, cached_input_per_mtok: 0.1, output_per_mtok: 5 };
    file.providers.push({
      ...{ id: "far", dialect: "openai", base_url: "https://models.example/v1", secret: "far.key" },
      models: [{ id: "big", price: { ...price, as_of: "2026-12-01" } }],
    });
    shop.models(file);
    own("away", helper(["model: far/big"]));
    own("near", helper([]));
    expect((await shop.cli(["run", "Κάτι"])).exit).toBe(0);
    expect(definition(server)).toContain('"enum":["near"]');
    expect((await newest()).contract.privacy).toEqual({
      ...{ local_only: true, allowed_providers: ["replay"] },
    });
  });
});
