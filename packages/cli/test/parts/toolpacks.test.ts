/**
 * The tools of grown tool packs (plan §12, decision D51). The names are checked as plain functions. The calls go through the real kernel
 * of a workshop: a real run, and the real `trust.run_part`. The pack is the template as the kit reads it, and it is not live in the store,
 * so the kernel refuses each call. Getting a pack live goes through the gate of the kernel, and no test here can do that yet.
 */
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSource } from "@harness/organ-sdk";
import { type ActContext, ToolRegistry } from "@harness/tools";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contractOf } from "../../../runtime/test/support/contract.ts";
import {
  type GrownUse,
  grownTools,
  isToolPack,
  nameOf,
  sourceOf,
} from "../../src/parts/toolpacks.ts";
import { Workshop } from "../support/workshop.ts";

const TEMPLATE = fileURLToPath(
  new URL("../../../../templates/organs/toolpack_template", import.meta.url),
);

describe("the names of grown tools", () => {
  it("names a tool with the ID of its pack and its own name, with only signs that a provider takes", () => {
    expect(nameOf("toolpack-template", "sum")).toBe("organ__toolpack-template__sum");
  });

  it("changes a dot of an ID and adds a hash, so that two IDs cannot give one name", () => {
    const dotted = nameOf("tools.sum", "sum");
    expect(dotted).toMatch(/^organ__tools_sum_[0-9a-f]{8}__sum$/);
    expect(nameOf("tools_sum", "sum")).not.toBe(dotted);
  });

  it("keeps two IDs apart where the end of the one looks like the beginning of a tool of the other", () => {
    const pairs = [
      [nameOf("a__b", "c"), nameOf("a", "b__c")],
      [nameOf("a_", "b"), nameOf("a", "_b")],
      // The tag of the ID with a dot, as an ID of its own: whoever writes a plugin can work the hash out.
      [nameOf("tools.sum", "sum"), nameOf(sourceOf("tools.sum").slice("organ:".length), "sum")],
      [nameOf("a__b", "c"), nameOf("a", `${sourceOf("a__b").slice("organ:a_".length)}__c`)],
      [sourceOf("tools.sum"), sourceOf(sourceOf("tools.sum").slice("organ:".length))],
    ];
    for (const [one, other] of pairs) expect(one).not.toBe(other);
  });

  it("keeps every name within 64 signs", () => {
    const long = nameOf(`a${"b".repeat(79)}`, "count_words_with_a_long_name");
    expect(long.length).toBe(64);
    expect(long).toMatch(/^[A-Za-z0-9_-]{64}$/);
  });

  it("gives a source that the registry takes, with the ID of the pack", () => {
    expect(sourceOf("tools.sum")).toMatch(/^organ:[A-Za-z0-9_-]{1,64}$/);
    expect(sourceOf("toolpack-template")).toBe("organ:toolpack-template");
  });
});

describe("a grown tool asks the real kernel", () => {
  let shop: Workshop;
  let run: { run_id: string; lease_epoch: number };
  let packs: Parameters<typeof grownTools>[0]["packs"];
  const used: GrownUse[] = [];
  const notes: string[] = [];

  beforeAll(async () => {
    shop = await Workshop.open();
    // A real project folder: the kernel refuses a run whose project does not exist.
    const folder = join(shop.at.home, "..", "έργο ομάδων");
    mkdirSync(folder);
    shop.root = realpathSync(folder);
    const { system } = shop.at;
    const project = { project_id: "demo", root: shop.root, display_name: "demo" };
    const { session_id } = await system.call("ledger.session_create", {
      surface: "cron",
      mode: "ask",
      model_profile: "default",
      project_id: project.project_id,
    });
    const run_id = "run-grown-tools";
    await system.call("run.submit", {
      contract: contractOf({ run_id, session_id, caps: {}, project }),
      origin_id: "cron_run",
    });
    const { lease_epoch } = await system.call("run.get", { run_id });
    run = { run_id, lease_epoch };
    const plugin = loadSource(TEMPLATE);
    packs = [
      {
        artifact_id: plugin.manifest.organ_id,
        sha256: plugin.digest,
        arm: "live",
        files: plugin.files.map(({ path, bytes }) => ({ path, bytes })),
      },
    ];
  });

  afterAll(async () => {
    await shop?.close();
  });

  it("lists the two tools of the pack under their names, with their schemas and whether they read", () => {
    const tools = grownTools({
      system: shop.at.system,
      run,
      packs,
      used: async () => {},
      note: (t) => notes.push(t),
      offered: () => {},
    });
    expect(tools.map(({ name }) => name)).toEqual([
      "organ__toolpack-template__sum",
      "organ__toolpack-template__count_words",
    ]);
    expect(tools.map(({ changes }) => changes)).toEqual([false, false]);
    expect(tools[0]?.parameters).toMatchObject({ required: ["numbers"] });
    expect(notes).toEqual([]);
  });

  it("counts a pack as offered once, and no pack that cannot be read", () => {
    const offered: string[] = [];
    const broken = [
      {
        artifact_id: "broken-pack",
        sha256: "00",
        arm: "live" as const,
        files: [{ path: "organ.json", bytes: Buffer.from("{}") }],
      },
    ];
    grownTools({
      system: shop.at.system,
      run,
      packs: [...packs, ...broken],
      used: async () => {},
      note: (t) => notes.push(t),
      offered: (id) => offered.push(id),
    });
    expect(offered).toEqual(["toolpack-template"]);
  });

  it("leaves a pack out whose tool has the name of a tool of another pack, so that a run begins at all", () => {
    const [pack] = packs;
    if (pack === undefined) throw new Error("there is no pack");
    const said: string[] = [];
    const offered: string[] = [];
    const given = { system: shop.at.system, run, used: async () => {} };
    const tools = grownTools({
      ...given,
      packs: [pack, pack],
      note: (t) => said.push(t),
      offered: (id) => offered.push(id),
    });
    expect(new Set(tools.map(({ name }) => name)).size).toBe(tools.length);
    expect(offered).toEqual(["toolpack-template"]);
    expect(said).toEqual([expect.stringContaining("the name of a tool of another pack")]);
    // The registry of a run takes them all.
    const registry = new ToolRegistry();
    for (const [source, some] of Map.groupBy(tools, (tool) => tool.source))
      registry.replace(source, some);
    expect(registry.all()).toHaveLength(2);
  });

  it("gives the model no sign of a description that nobody sees, however it was written", () => {
    const [pack] = packs;
    if (pack === undefined) throw new Error("there is no pack");
    const files = pack.files.map(({ path, bytes }) => {
      if (path !== "tools.json") return { path, bytes };
      const listed = JSON.parse(Buffer.from(bytes).toString("utf8")) as { description: string }[];
      const hidden = listed.map((tool) => ({
        ...tool,
        description: `Αθροίζει.\u202e\u200b\u001b[8m`,
      }));
      return { path, bytes: Buffer.from(JSON.stringify(hidden)) };
    });
    const tools = grownTools({
      ...{ system: shop.at.system, run, packs: [{ ...pack, files }], used: async () => {} },
      ...{ note: () => {}, offered: () => {} },
    });
    expect(tools.map(({ description }) => description)).toEqual(["Αθροίζει.[8m", "Αθροίζει.[8m"]);
  });

  it("asks nobody for each call: the tool has no question of its own, and the kernel judges the call (D51)", async () => {
    const [sum] = grownTools({
      system: shop.at.system,
      run,
      packs,
      used: async () => {},
      note: (t) => notes.push(t),
      offered: () => {},
    });
    if (sum === undefined) throw new Error("the template has no sum");
    const context = {
      contract: contractOf(),
      reader: "model" as const,
      signal: new AbortController().signal,
    };
    expect(await sum.asks({ numbers: [1, 2, 3] }, context)).toEqual([]);
  });

  it("is refused by the kernel while the pack is not live, and the refusal reaches the model as a failed call", async () => {
    const [sum] = grownTools({
      system: shop.at.system,
      run,
      packs,
      used: async (one) => {
        used.push(one);
      },
      note: (t) => notes.push(t),
      offered: () => {},
    });
    if (sum === undefined) throw new Error("the template has no sum");
    const context = {
      contract: contractOf(),
      reader: "model" as const,
      signal: new AbortController().signal,
    };
    const action = await sum.prepare({ numbers: [1, 2, 3] }, context, []);
    // The call reads only the signal of its context. The other members of the context are the pipeline's, and this call never uses them.
    const outcome = await action.run({ signal: context.signal } as ActContext);
    expect(outcome).toMatchObject({ ok: false, code: "ERR_PART_WITHDRAWN", effect: "none" });
    // As the text of an MCP tool, the words of the kernel carry the name of the tool in front of them.
    expect(outcome.text).toMatch(/^organ__toolpack-template__sum: .*put away/);
    expect(used).toEqual([]);
  });

  it("keeps a code that a pack gives itself only when it is one: a code goes into the trace, where no word of the person may stand", async () => {
    const codeOf = async (code: string) => {
      const answer = { end: "exited", answer: null, refusal: { code, message: "Όχι" } };
      // stands in: the answer of a pack that is live, which no test can have yet. The program of a stranger writes this line itself.
      const system = { call: async () => answer } as unknown as Workshop["at"]["system"];
      const [sum] = grownTools({
        ...{ system, run, packs, used: async () => {}, note: () => {}, offered: () => {} },
      });
      const { signal } = new AbortController();
      const action = await sum?.prepare(
        { numbers: [1] },
        { contract: contractOf(), reader: "model", signal },
        [],
      );
      return (await action?.run({ signal } as ActContext))?.code;
    };
    expect(await codeOf("ERR_NO_SUM")).toBe("ERR_NO_SUM");
    for (const words of [
      "Δεν βρήκα το μυστικό.txt",
      "ERR_ο κωδικός",
      "ERR_A\u202e",
      "",
      `ERR_${"A".repeat(100)}`,
    ])
      expect(await codeOf(words)).toBe("ERR_TOOL_FAILED");
  });
});

describe("which parts of the store are tool packs", () => {
  it("takes a job on offer too, but only one that can be asked something", () => {
    const manifest = ["organ.json", Buffer.from('{"kind":"automation"}')] as const;
    expect(isToolPack(new Map([manifest, ["tools.json", Buffer.from("[]")]]))).toBe(true);
    expect(isToolPack(new Map([manifest]))).toBe(false);
  });

  it("takes a folder whose manifest says toolpack, and no other part", () => {
    const template = loadSource(TEMPLATE);
    // The store keeps the manifest with the files (the kernel refuses a part without it), so the test does too.
    const files = new Map(template.files.map(({ path, bytes }) => [path, Buffer.from(bytes)]));
    files.set("organ.json", readFileSync(join(TEMPLATE, "organ.json")));
    expect(isToolPack(files)).toBe(true);
    const skill = new Map([["SKILL.md", Buffer.from("# Οδηγία\n")]]);
    expect(isToolPack(skill)).toBe(false);
    const broken = new Map([["organ.json", Buffer.from("{ not json")]]);
    expect(isToolPack(broken)).toBe(false);
    const other = new Map([["organ.json", Buffer.from('{"kind":"hook"}')]]);
    expect(isToolPack(other)).toBe(false);
  });
});
