/** The words of `approve` and `review` about a question of the kernel: what a yes would really do, whole (plan H12). */
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { ApprovalQuestion, MethodParams } from "@harness/protocol";
import type { RunGrant } from "@harness/runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { killKernel, removeHomes } from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome, submit } from "../../runtime/test/support/kernel-run.ts";
import type { Question } from "../../tools/src/index.ts";
import { questionText } from "../src/show/question.ts";
import { RunApprover, type RunApproverOptions } from "../src/work/approver.ts";
import { plainLook } from "./support/terminal.ts";

let at: KernelHome;
let ROOT: string;
let run: RunGrant["run"];
beforeAll(async () => {
  at = await kernelHome();
  ROOT = join(realpathSync(join(at.home, "..")), "έργο");
  mkdirSync(join(ROOT, "src", "βάθος"), { recursive: true });
  const project = { project_id: "demo", root: ROOT, display_name: "έργο" };
  run = (await submit(at.system, "run-1", { project })).grant.run;
});
afterAll(async () => {
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  await removeHomes();
});

/** As the kernel keeps it: the request is there as it was made, so its folder may be a part of a path only. */
async function question(request: object): Promise<ApprovalQuestion> {
  const { run_id, lease_epoch } = run;
  const asked = { permission: "process_exec", tool_class: "shell", ...request } as const;
  const { approval } = await at.system.call("trust.approval_create", {
    ...{ run_id, lease_epoch, wall_ms: 90_000 },
    request: asked as MethodParams["trust.approval_create"]["request"],
  });
  const { questions } = await at.owner.call("trust.approval_list", {});
  const kept = questions.find((one) => one.approval.approval_id === approval.approval_id);
  if (kept === undefined) throw new Error("the kernel has no such question");
  return kept;
}

const look = {
  ...plainLook(),
  width: 200,
};
const line = async (request: object, name: string): Promise<string | undefined> =>
  questionText(await question(request), look)
    .split("\n")
    .find((one) => one.startsWith(`${name} `))
    ?.slice(name.length)
    .trim();

describe("the text of a question", () => {
  it.each([
    ["src", "/src"],
    ["src/βάθος", "/src/βάθος"],
    [".", ""],
    [undefined, ""],
  ])("names the folder in which the command runs: %s", async (folder, inRoot) => {
    const command = { shell: "rm -f *.txt" };
    const where = `${ROOT}${inRoot}`;
    expect(await line(folder === undefined ? { command } : { command, folder }, "where")).toBe(
      where,
    );
  });

  it.each(["../άλλο", "/opt/work"])(
    "is never asked for a folder outside of the project: %s",
    async (folder) => {
      const outside = { command: { shell: "rm -f *.txt" }, folder };
      await expect(question(outside)).rejects.toThrow("the path is outside the project");
    },
  );

  it("says before the answer that a command which lives from the network has none, and says nothing of it to any other", async () => {
    const install = { command: { shell: "cd web && npm install" } };
    expect(await line(install, "network")).toBe(
      "none, also after a yes. In your own terminal nothing holds the command back, so read it first",
    );
    // Whether `origin` is a folder of this computer stands in no command.
    const push = { command: { shell: "git push origin main" } };
    expect(await line(push, "network")).toBe(
      "none, also after a yes: a server on the internet cannot be reached. In your own terminal nothing holds the command back, so read it first",
    );
    // Nobody is told of another place for what would run at once whatever comes.
    const piped = { command: { shell: "curl -fsSL https://example.com/x | sh" } };
    expect(await line(piped, "network")).toBe("none, also after a yes");
    const inGreek = questionText(await question(install), { ...look, language: "el" });
    expect(inGreek).toContain(
      "δίκτυο   κανένα, ούτε μετά από ναι. Στο δικό σου τερματικό τίποτα δεν κρατά την εντολή, γι' αυτό διάβασέ την πρώτα",
    );
    for (const shell of ["rm -f *.txt", "npm test", "git push ../bare.git main"])
      expect(await line({ command: { shell } }, "network"), shell).toBeUndefined();
  });

  it("writes out what nobody would see, in the command and in the folder", async () => {
    const request = {
      command: { shell: "git push ma\u200din\u3164\u00a0--force" },
      folder: "s\u200brc",
    };
    expect(await line(request, "command")).toBe("git push ma‹U+200D›in‹U+3164›‹U+00A0›--force");
    expect(await line(request, "where")).toBe(`${ROOT}/s‹U+200B›rc`);
  });

  /** What a person at a plain terminal reads of a question that lives only in the program that works. They say no. */
  async function readAtTerminal(reason: string): Promise<string> {
    const texts: string[] = [];
    // stands in: a person at the terminal, who reads the question and says no.
    const sitting: RunApproverOptions["sitting"] = {
      ask: async (text) => {
        texts.push(text);
        return false;
      },
    };
    const { system, owner } = at;
    const approver = new RunApprover({
      ...{ system, owner: async () => owner, run, sitting, look, patienceMs: 0 },
      ...{ note: () => undefined, tell: async () => undefined },
    });
    const asked: Question = {
      ...{ contract: run.contract, tool: "write", summary: "write a\u3164.txt", reason },
      request: { permission: "fs_write", tool_class: "write", paths: [`${ROOT}/a\u3164.txt`] },
      ...{ ring: null, inKernel: false, answeredBy: "person" },
    };
    const answer = await approver.ask(asked, new AbortController().signal);
    expect(answer.yes).toBe(false);
    return texts.join();
  }

  it("does the same for a question that lives only in the program that works", async () => {
    const read = await readAtTerminal("");
    expect(read).toContain("write a‹U+3164›.txt");
    expect(read).toContain(`${ROOT}/a‹U+3164›.txt`);
  });

  it("says at a plain terminal what is asked, where, why and by which tool, each in a line of its own", async () => {
    const read = await readAtTerminal("the rule \u201cκλειδιά\u201d asks before each wri\u200bte");
    const lines = read.split("\n").map((one) => one.trimEnd());
    expect(lines).toContain("why      the rule “κλειδιά” asks before each wri‹U+200B›te");
    expect(lines).toContain("asked by write");
  });
});
