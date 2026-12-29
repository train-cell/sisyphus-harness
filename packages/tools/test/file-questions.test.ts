/** A question about files over the real kernel (finding H2 of the audit, D240): the kernel keeps it, and its yes is used right before the tool acts. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { KernelError } from "@harness/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { FormatName } from "../src/code-intel/formats.ts";
import { written } from "../src/core/file-tools.ts";
import { shortDigest } from "../src/files/edit-format.ts";
import { sha256Of } from "../src/files/text-file.ts";
import type { Approver, Question } from "../src/run/approver.ts";
import { askSomebody } from "../src/run/ask.ts";
import { filesAsked } from "../src/run/asked-lines.ts";
import { ALL_OFF } from "../src/settings.ts";
import type { Tool } from "../src/tool.ts";
import { codeWorld } from "./support/code-world.ts";
import { closeKernelWorlds, type KernelWorld, kernelWorld } from "./support/kernel-world.ts";
import { read } from "./support/world.ts";

afterEach(closeKernelWorlds);

const NOTES = "πρώτη\nδεύτερη\nτρίτη\n";
const digest = shortDigest(sha256Of(NOTES));
const edit = { path: "notes.md", digest, edits: [{ from: 2, text: "2" }] };

/** A question, and the lines that its person reads. */
type Seen = Question & { readonly lines?: readonly string[] };

interface Person {
  /** What they do before they answer. */
  readonly first?: () => void;
  readonly says?: boolean;
}

/** stands in: the person at the screen. The question and their answer are written into the real kernel, as the screen does it. */
function person(
  at: { world?: KernelWorld },
  asked: Seen[],
  { first, says = true }: Person = {},
): Approver {
  return {
    ask: async (question) => {
      if (at.world === undefined || question.request === null) throw new Error("not ready");
      const { system, owner, store, contract } = at.world;
      const { run_id } = contract;
      const { lease_epoch } = (await store.open()).run;
      const { request, files } = question;
      const change = files?.change === undefined ? {} : { change: files.change };
      const about = { run_id, lease_epoch, request, ...change };
      const { approval } = await system.call("trust.approval_create", about);
      const { approval_id, decision_revision } = approval;
      const [file] = (await filesAsked(owner, approval)) ?? [];
      asked.push({ ...question, lines: file?.lines.map(({ sign, text }) => sign + text) ?? [] });
      await owner.call("trust.approval_resolve", {
        ...{ approval_id, decision_revision, decision: says ? "approved" : "denied" },
        ...{ decided_by: { kind: "owner", id: "owner" }, decided_by_surface: "tui" },
        decided_utc: "2026-12-23T10:00:00.000Z",
      });
      first?.();
      return says ? { yes: true, approvalId: approval_id } : { yes: false, reason: "no" };
    },
  };
}

async function worldWith(
  files: Readonly<Record<string, string>>,
  how: Person = {},
  more: readonly Tool[] = [],
) {
  const at: { world?: KernelWorld } = {};
  const asked: Seen[] = [];
  const approver = person(at, asked, how);
  const world = await kernelWorld(files, { mode: "ask" }, { approver, more, settings: ALL_OFF });
  at.world = world;
  const answers = async () =>
    (await world.system.call("run.review", { run_id: world.contract.run_id })).approvals.answers;
  return { ...world, asked, answers };
}

it("a change waits with both digests, and its yes is used before the file is another one", async () => {
  const { call, root, asked, answers, effects } = await worldWith({ "notes.md": NOTES });
  expect(await call("edit", edit)).toMatchObject({ ok: true });
  expect(read(root, "notes.md")).toBe("πρώτη\n2\nτρίτη\n");
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatchObject({ tool: "edit", inKernel: false, answeredBy: "review" });
  expect(asked[0]?.files?.change).toEqual({
    tool: "edit",
    files: [
      {
        before_sha256: sha256Of(NOTES),
        after_sha256: sha256Of("πρώτη\n2\nτρίτη\n"),
        edit: { at: 11, gone: 14, text: "2" },
      },
    ],
  });
  const [given] = await answers();
  expect(given?.summary).toBe('Change in "Δοκιμή" with edit: "notes.md" (+1 -1)');
  expect(given?.used_at).not.toBeNull();
  expect((await effects()).map(({ kind, state }) => [kind, state])).toEqual([
    ["approved_files", "confirmed"],
  ]);
  // A second change is a question of its own.
  expect(await call("write", { path: "new.txt", text: "ένα\n" })).toMatchObject({ ok: true });
  expect(asked[1]?.files?.change?.files[0]).toMatchObject({ before_sha256: null });
  expect(read(root, "new.txt")).toBe("ένα\n");
});

it("a yes is worth nothing when the file is another one meanwhile, and nothing is written over", async () => {
  const at: { root?: string } = {};
  const first = () => writeFileSync(join(at.root ?? "", "notes.md"), "του ανθρώπου\n");
  const { call, root, answers } = await worldWith({ "notes.md": NOTES }, { first });
  at.root = root;
  const said = await call("edit", edit);
  expect(said).toMatchObject({ ok: false, code: "ERR_APPROVAL_DRIFT", effect: "none" });
  expect(said.text).toContain("Nothing was done");
  expect(read(root, "notes.md")).toBe("του ανθρώπου\n");
  expect((await answers())[0]?.used_at).toBeNull();
});

it("a file that is another one before the question stands is told to the model, and nobody is asked", async () => {
  const { call, root, kernel, asked } = await worldWith({ "notes.md": NOTES });
  // The last word of the kernel comes before the question. In this moment somebody else saves the file.
  kernel.afterAnswer = ({ permission }) => {
    if (permission === "fs_write" && kernel.asked.length > 3)
      writeFileSync(join(root, "notes.md"), "του ανθρώπου\n");
  };
  const said = await call("edit", edit);
  expect(said).toMatchObject({ ok: false, code: "ERR_APPROVAL_DRIFT" });
  expect(said.text).toContain("read it and ask again");
  expect([asked, read(root, "notes.md")]).toEqual([[], "του ανθρώπου\n"]);
});

it("a no writes nothing", async () => {
  const { call, root } = await worldWith({ "notes.md": NOTES }, { says: false });
  const said = await call("edit", edit);
  expect(said).toMatchObject({ ok: false, code: "ERR_APPROVAL_DENIED" });
  expect(read(root, "notes.md")).toBe(NOTES);
});

it("all files of one call are one question", async () => {
  // stands in: a tool that changes two files at once, as a new name for a symbol does with a language server.
  const both: Tool = {
    ...{ name: "both", source: "test", toolClass: "edit", changes: true, description: "x" },
    parameters: { type: "object", properties: {}, additionalProperties: false },
    asks: async (_values, { contract }) =>
      ["a.txt", "b.txt"].flatMap((name) =>
        (["fs_read", "fs_write"] as const).map((permission) => ({
          ...{ permission, tool_class: "edit" as const },
          paths: [join(contract.project.root, name)],
        })),
      ),
    prepare: async (_values, { contract }) => {
      const { root } = contract.project;
      const versions = ["a.txt", "b.txt"].map((name) => {
        const bytes = Buffer.from("νέο\n");
        const place = { absolute: join(root, name), relative: name, root };
        return { place, old: null, text: "νέο\n", bytes, after: sha256Of(bytes), mode: 0o644 };
      });
      return written("both", versions as never, "done", undefined);
    },
  };
  const { call, root, asked, answers, rules } = await worldWith({}, {}, [both]);
  // What only the person may allow counts for the whole change, also when it is the second file.
  rules.path("ask", "b.txt", { access: "write", isForPerson: true, reason: "b is mine" });
  expect(await call("both", {})).toMatchObject({ ok: true });
  expect(asked).toHaveLength(1);
  expect(asked[0]?.request?.paths).toEqual([join(root, "a.txt"), join(root, "b.txt")]);
  expect(asked[0]?.files?.change?.files).toHaveLength(2);
  expect(asked[0]).toMatchObject({ answeredBy: "person" });
  expect(asked[0]?.reason).toContain("b is mine");
  expect(await answers()).toHaveLength(1);
  expect([read(root, "a.txt"), read(root, "b.txt")]).toEqual(["νέο\n", "νέο\n"]);
});

it("a file that a rule keeps for the person is asked about before it is read, and before it is changed", async () => {
  const at: { world?: KernelWorld } = {};
  const asked: Seen[] = [];
  const world = await kernelWorld({ "notes.md": NOTES }, {}, { approver: person(at, asked) });
  at.world = world;
  world.rules.path("ask", "notes.md");
  expect(await world.call("read", { path: "notes.md" })).toMatchObject({ ok: true });
  const paths = [join(world.root, "notes.md")];
  expect(asked.map(({ request, files }) => [request?.permission, files])).toEqual([
    ["fs_read", { paths }],
  ]);
  expect(await world.call("edit", edit)).toMatchObject({ ok: true });
  expect(asked.map(({ request }) => request?.permission)).toEqual([
    "fs_read",
    "fs_read",
    "fs_write",
  ]);
  const { approvals } = await world.system.call("run.review", { run_id: world.contract.run_id });
  expect(approvals.answers.map(({ used_at }) => used_at === null)).toEqual([false, false, false]);
});

const TEXT = "ένα\nδύο\nτρία\n";
/** The same change in each form that a model can be given: the profile of the model names one of them. stands in: the model that writes it. */
const FORMS: Readonly<Record<FormatName, (mark: string) => object>> = {
  anchored: (mark) => ({
    digest: shortDigest(sha256Of(TEXT)),
    edits: [{ from: mark, text: "2" }],
  }),
  replace: () => ({ edits: [{ old: "δύο", text: "2" }] }),
  patch: () => ({ patch: "@@ -1,3 +1,3 @@\n ένα\n-δύο\n+2\n τρία\n" }),
};

it.each(Object.keys(FORMS) as FormatName[])(
  "the question holds the line of before and the new one, whatever the form of the edit is: %s",
  async (format) => {
    const at: { world?: KernelWorld } = {};
    const asked: Seen[] = [];
    const world = await codeWorld({
      ...{ files: { "a.txt": TEXT }, format, contract: { mode: "ask" } },
      approver: person(at, asked),
    });
    at.world = world;
    const shown = await world.call("read", { path: "a.txt" });
    const mark = /^(\S+)\|δύο$/mu.exec(shown.text)?.[1] ?? "";
    const done = await world.call("edit", { path: "a.txt", ...FORMS[format](mark) });
    expect([done.ok, done.ok ? "" : done.text]).toEqual([true, ""]);
    expect(asked[0]?.lines).toEqual([" ένα", "-δύο", "+2", " τρία"]);
  },
);

it("the question about `write` holds every line that comes and every one that goes", async () => {
  const { call, asked } = await worldWith({ "a.txt": TEXT });
  const values = { path: "a.txt", digest: shortDigest(sha256Of(TEXT)), text: "ένα\n2\n" };
  expect(await call("write", values)).toMatchObject({ ok: true });
  expect(asked[0]?.lines).toEqual([" ένα", "-δύο", "-τρία", "+2"]);
});

it("a hook that asks brings the change along, and its question stays in this program", async () => {
  const at: { world?: KernelWorld } = {};
  const asked: Seen[] = [];
  const world = await kernelWorld(
    { "notes.md": NOTES },
    {},
    {
      // stands in: the person at the terminal of the run.
      approver: {
        ask: async (question) => {
          asked.push(question);
          return { yes: true };
        },
      },
      // stands in: a program of the person that looks at each call.
      hooks: {
        before: async () => ({
          action: "ask",
          reason: "look at this one",
        }),
      },
    },
  );
  at.world = world;
  const done = await world.call("edit", edit);
  expect([done.ok, done.ok ? "" : done.text]).toEqual([true, ""]);
  expect(asked[0]).toMatchObject({ request: null, byHook: true });
  expect(asked[0]?.files?.paths).toEqual([join(world.root, "notes.md")]);
  expect(asked[0]?.files?.change?.files[0]?.edit?.text).toBe("2");
});

it("a yes is left alone when a rule of the person allows the file by then", async () => {
  const at: { world?: KernelWorld } = {};
  const asked: Seen[] = [];
  const first = () => void at.world?.rules.clear();
  const world = await kernelWorld(
    { "notes.md": NOTES },
    {},
    { approver: person(at, asked, { first }) },
  );
  at.world = world;
  world.rules.path("ask", "notes.md", { access: "write" });
  const done = await world.call("edit", edit);
  expect([done.ok, done.ok ? "" : done.text]).toEqual([true, ""]);
  expect(asked.map(({ request }) => request?.permission)).toEqual(["fs_write"]);
  const { approvals } = await world.system.call("run.review", { run_id: world.contract.run_id });
  expect(approvals.answers.map(({ used_at }) => used_at)).toEqual([null]);
});

describe("when the kernel keeps no question", () => {
  const files = { paths: ["/x/a.md"], change: { tool: "edit", files: [] } };
  const request = { permission: "fs_write", tool_class: "edit", paths: files.paths } as const;
  const asks = (error: Error, about: object = { request, files }) => {
    // stands in: a kernel that refuses, or that is gone, while the question is written down.
    const approver: Approver = {
      ask: async () => {
        throw error;
      },
    };
    const question = { tool: "edit", summary: "edit a.md", answer: null, hookAsk: null };
    const judges = { contract: {} as never, approver };
    const { signal } = new AbortController();
    return askSomebody(judges, { ...question, request: null, ...about }, true, signal);
  };
  const failure = (code: string, outcome: "answered" | "unknown_outcome" = "answered") =>
    new KernelError({ code, message: "the kernel says why", outcome });

  it("the model hears why, and the run goes on", async () => {
    for (const code of ["ERR_APPROVAL_DRIFT", "ERR_CONTRACT_RULE", "ERR_DENIED"]) {
      const said = await asks(failure(code));
      expect(said).toMatchObject({ allow: false, code });
      expect(said).toHaveProperty("reason", expect.stringContaining("the kernel says why"));
    }
  });

  it("whatever is no answer about these files still ends the run", async () => {
    await expect(asks(failure("ERR_STALE_LEASE"))).rejects.toThrow("the kernel says why");
    await expect(asks(failure("ERR_DENIED", "unknown_outcome"))).rejects.toThrow();
    await expect(asks(new Error("a mistake of ours"))).rejects.toThrow("a mistake of ours");
    // A command has a way of its own.
    await expect(asks(failure("ERR_DENIED"), {})).rejects.toThrow("the kernel says why");
  });
});
