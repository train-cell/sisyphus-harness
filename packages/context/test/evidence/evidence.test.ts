/** Long outputs: the model gets the lines that matter, the rest is behind a handle of the project (plan 7.1, H4, H6). */
import { KernelClient } from "@harness/protocol";
import type { PlannedCall, ToolHost, ToolOutcome } from "@harness/runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  killKernel,
  makeHome,
  type RunningKernel,
  removeHomes,
  startKernel,
} from "../../../protocol/test/client/support/real-kernel.ts";
import {
  args,
  call,
  calls,
  closeReplays,
  replay,
  says,
  text,
} from "../../../runtime/test/support/replay.ts";
import { EDIT, READ, run, World } from "../../../runtime/test/support/task.ts";
import { withEvidence } from "../../src/evidence/host.ts";
import { relevantLines } from "../../src/evidence/lines.ts";
import { type ReadScope, withReadCache } from "../../src/evidence/read-cache.ts";
import {
  type EvidenceStore,
  handlesIn,
  KernelEvidence,
  MemoryEvidence,
  PIECE_BYTES,
} from "../../src/evidence/store.ts";
import { ContextFlags } from "../../src/flags.ts";
import { contractOf } from "../support/contract.ts";
import { flagRow } from "../support/session.ts";

const on = (...ids: string[]) =>
  new ContextFlags(
    "*",
    ids.map((id) => flagRow(`context.${id}`, true)),
  );

let kernel: RunningKernel;
let system: KernelClient;
beforeAll(async () => {
  const home = await makeHome();
  kernel = await startKernel(home);
  system = await KernelClient.connect({ appHome: home, as: "system" });
});
afterAll(async () => {
  system?.close();
  if (kernel !== undefined) await killKernel(kernel);
  await closeReplays();
  await removeHomes();
});

/** A test log of 5,000 lines with one failure in the middle. */
const LOG = [
  "$ pytest -q",
  "collected 5000 items",
  ...Array.from({ length: 2_500 }, (_, at) => `tests/test_${at}.py . ok`),
  "    def test_cents():",
  "E       AssertionError: assert 1249 == 1250",
  "src/totals.py:42: AssertionError",
  ...Array.from({ length: 2_500 }, (_, at) => `γέμισμα ${at} 🙂`),
  "FAILED tests/test_totals.py::test_cents",
  "1 failed, 4999 passed in 3.2s",
].join("\n");

describe("the lines that matter", () => {
  it("are the failure with its place, the beginning and the end", () => {
    const { text: shown, shownLines, totalLines } = relevantLines(LOG, 1_500);
    expect(Buffer.byteLength(shown)).toBeLessThanOrEqual(1_500);
    for (const part of [
      "1: $ pytest -q",
      "2504: E       AssertionError: assert 1249 == 1250",
      "2505: src/totals.py:42: AssertionError",
      "FAILED tests/test_totals.py::test_cents",
      "1 failed, 4999 passed",
    ]) {
      expect(shown).toContain(part);
    }
    expect(totalLines).toBe(5_007);
    const gaps = [...shown.matchAll(/\[(\d+) lines? left out\]/g)].map(([, count]) =>
      Number(count),
    );
    expect(shownLines + gaps.reduce((sum, count) => sum + count, 0)).toBe(totalLines);
  });

  it.each([
    "Error: Cannot find module './x'",
    "error TS2322: Type 'string' is not assignable",
    "java.lang.NullPointerException: x",
    "fatal: not a git repository",
    "panic: runtime error: index out of range",
    "npm ERR! code ELIFECYCLE",
    "not ok 3 - adds numbers",
    "ls: foo: No such file or directory",
    "zsh: command not found: foo",
    "Segmentation fault: 11",
    "Permission denied",
    "Uncaught (in promise) boom",
    "Σφάλμα: το αρχείο λείπει",
    "ΣΦΑΛΜΑ στη γραμμή 3",
    "Αποτυχια σύνδεσης",
    "Εξαίρεση: άκυρη τιμή",
    "Δεν υπάρχει το αρχείο",
  ])("find %s in the middle of 100,000 lines", (error) => {
    for (const other of ["test case passed", "το βήμα έγινε"]) {
      const many = Array.from({ length: 50_000 }, (_, at) => `${other} ${at}`);
      const { text: shown } = relevantLines([...many, error, ...many].join("\n"), 2_000);
      expect(shown).toContain(`50001: ${error}`);
    }
  });

  it("are found in time that grows with the output, whatever stands in it", () => {
    for (const piece of ["a.", "./-\\", "A", "E ", "left "]) {
      const line = piece.repeat(400 / piece.length);
      const began = performance.now();
      relevantLines(Array.from({ length: 20_000 }, () => line).join("\n"), 2_000);
      expect(performance.now() - began, piece).toBeLessThan(2_000);
    }
  });

  it("are all of a short output, and never half a letter or more than the room", () => {
    expect(relevantLines("μικρό\nκείμενο", 100).text).toBe("μικρό\nκείμενο");
    const long = `error: ${"🙂".repeat(5_000)}`;
    for (const room of [0, 1, 50, 300, 999, 2_000]) {
      const { text: shown } = relevantLines(`${long}\n${LOG}`, room);
      expect(Buffer.byteLength(shown), `${room}`).toBeLessThanOrEqual(Math.max(room, 34));
      expect(shown.isWellFormed()).toBe(true);
    }
  });
});

describe.each(["memory", "kernel"] as const)("kept content in the %s", (where) => {
  const store = (): EvidenceStore =>
    where === "memory" ? new MemoryEvidence() : new KernelEvidence(system);

  it("comes back letter by letter, also when it is longer than one piece", async () => {
    const evidence = store();
    const long = `α${"🙂β".repeat(PIECE_BYTES / 4)}`;
    for (const [content, pieces] of [
      ["", 1],
      ["Ελληνικά and English", 1],
      [long, 2],
    ] as const) {
      const handles = await evidence.keep("proj-a", content);
      expect(handles).toHaveLength(pieces);
      expect(await evidence.read("proj-a", handles)).toBe(content);
      expect(await evidence.keep("proj-a", content)).toEqual(handles);
    }
  });

  it("is given to its own project only, and a handle that is none is refused", async () => {
    const evidence = store();
    const [handle = ""] = await evidence.keep("proj-a", `μυστικό ${where}`);
    await expect(evidence.read("proj-b", handle)).rejects.toMatchObject({
      code: "ERR_EVIDENCE_NOT_FOUND",
    });
    // The answer for another project is the answer for content that nobody has.
    const nobody = `evidence://${"0".repeat(64)}`;
    const messages = await Promise.all(
      [evidence.read("proj-b", handle), evidence.read("proj-b", nobody)].map((read) =>
        read.catch((error: Error) => error.message),
      ),
    );
    expect(messages[0]).toBe(messages[1]);
    for (const wrong of [
      "evidence://../../etc",
      `evidence://${"A".repeat(64)}`,
      "",
      `${handle}0`,
    ]) {
      await expect(evidence.read("proj-a", wrong)).rejects.toMatchObject({
        code: "ERR_EVIDENCE_HANDLE",
      });
    }
    expect(handlesIn(`α ${handle} β ${handle}, ${nobody}.`)).toEqual([handle, nobody]);
  });
});

describe("a tool with a long output", () => {
  const world = () => {
    const made = new World();
    made.files.set("log.txt", LOG);
    return made;
  };

  it("shows the lines that matter in a run, and all of it is behind the handle", async () => {
    const { adapter, bodies } = await replay("openai", [
      calls(call("c1", "read"), args({ path: "log.txt" })),
      says(text("Βρέθηκε")),
    ]);
    const evidence = new KernelEvidence(system);
    const flags = on("evidence_lines");
    const host = withEvidence({ host: world(), evidence, flags, maxBytes: 2_000 });
    await run(adapter, { world: host as World });
    const sent = JSON.parse(bodies[1] ?? "").messages.at(-1).content as string;
    expect(sent).toContain("src/totals.py:42: AssertionError");
    expect(Buffer.byteLength(sent)).toBeLessThanOrEqual(2_000);
    const [handle = ""] = handlesIn(sent);
    expect(await evidence.read("demo", handle)).toBe(LOG);
    expect(flags.uses()).toEqual({ "context.evidence_lines": 1 });
  });

  it("is left to the runtime without the flag", async () => {
    const host = world();
    const evidence = new MemoryEvidence();
    expect(withEvidence({ host, evidence, flags: ContextFlags.allOff(), maxBytes: 10 })).toBe(host);
  });
});

describe("a read that is still true", () => {
  const scope: ReadScope = { snapshot: "s1", policy: "p1", model: "m1", toolVersion: "1" };
  const planned = (tool = READ, path = "a.md", contract = contractOf()): PlannedCall => ({
    contract,
    turn: 1,
    callId: "c",
    tool,
    values: { path },
    plan: { summary: "", effects: [] },
  });

  function cached(flags = on("read_cache")) {
    let [runs, now, live] = [0, 0, scope];
    let outcome: () => ToolOutcome = () => ({ ok: true, text: `run ${runs}` });
    const inner: ToolHost = {
      tools: [READ, EDIT],
      plan: async () => ({ summary: "", effects: [] }),
      run: async () => {
        runs += 1;
        return outcome();
      },
    };
    const host = withReadCache({
      host: inner,
      flags,
      scope: async () => live,
      now: () => now,
      maxAgeMs: 1_000,
    });
    const read = async (given = planned()) =>
      (await host.run(given, new AbortController().signal)).text;
    return {
      host,
      read,
      set: (next: { now?: number; scope?: Partial<ReadScope>; outcome?: () => ToolOutcome }) => {
        now = next.now ?? now;
        live = { ...live, ...next.scope };
        outcome = next.outcome ?? outcome;
      },
    };
  }

  it("is not made again, and it counts", async () => {
    const flags = on("read_cache");
    const { read } = cached(flags);
    expect([await read(), await read()]).toEqual(["run 1", "run 1"]);
    expect(flags.uses()).toEqual({ "context.read_cache": 1 });
    const off = cached(ContextFlags.allOff());
    expect([await off.read(), await off.read()]).toEqual(["run 1", "run 2"]);
  });

  it.each([
    ["the files", { scope: { snapshot: "s2" } }],
    ["the rules", { scope: { policy: "p2" } }],
    ["the model or its template", { scope: { model: "m2" } }],
    ["the tool", { scope: { toolVersion: "2" } }],
    ["the time", { now: 1_000 }],
    ["a state that nobody knows", { scope: { snapshot: null } }],
  ])("is made again after a change of %s", async (_what, change) => {
    const { read, set } = cached();
    await read();
    set(change);
    expect(await read()).toBe("run 2");
  });

  it("is made again for other arguments, another project and other rights", async () => {
    const { read } = cached();
    const other = contractOf();
    const texts = [
      await read(),
      await read(planned(READ, "b.md")),
      await read(
        planned(READ, "a.md", { ...other, project: { ...other.project, project_id: "proj-b" } }),
      ),
      await read(planned(READ, "a.md", { ...other, tool_classes: ["read"] })),
    ];
    expect(new Set(texts).size).toBe(4);
  });

  it("is made again after a change through the host, and a change is never answered from the cache", async () => {
    const { read, host } = cached();
    await read();
    expect([await read(planned(EDIT)), await read(planned(EDIT))]).toEqual(["run 2", "run 3"]);
    expect(await read()).toBe("run 4");
    host.clear();
    expect(await read()).toBe("run 5");
  });

  it("does not keep a failure, nor a read that ran beside a change", async () => {
    const { read, set, host } = cached();
    set({ outcome: () => ({ ok: false, code: "ERR_X", text: "failed" }) });
    await read();
    set({ outcome: () => ({ ok: true, text: "beside" }) });
    const slow = read();
    host.clear();
    await slow;
    set({ outcome: () => ({ ok: true, text: "after" }) });
    expect(await read()).toBe("after");
  });
});
