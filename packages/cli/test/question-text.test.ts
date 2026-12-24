/** The words of `approve` and `review` about a question of the kernel: what a yes would really do, whole (plan H12). */
import type { ApprovalQuestion } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { lookOf } from "../src/show/look.ts";
import { questionText } from "../src/show/question.ts";
import { RunApprover, type RunApproverOptions } from "../src/work/approver.ts";

const ROOT = "/Users/example/έργο";

/** As the kernel keeps it: the request is there as it was made, so its folder may be a part of a path only. */
const question = (request: object): ApprovalQuestion =>
  ({
    short_code: "ABCD-EFGH",
    approval: {
      approval_id: "ap-1",
      run_id: "run-1",
      kind: "tool_exec",
      summary: 'Run in "έργο": shell: …',
      payload: { request, wall_ms: 90_000 },
      payload_sha256: "a".repeat(64),
      target: ROOT,
      scopes: ["process_exec"],
      policy_version: "1.0.0",
      expires_at_utc: "2026-01-01T13:00:00.000Z",
      base_revision: null,
      issuer: { kind: "worker", id: "run-1" },
      decision_revision: 1,
    },
  }) as unknown as ApprovalQuestion;

const look = { ...lookOf({ stdout: {}, env: { NO_COLOR: "1" } } as never, true), width: 200 };
const line = (request: object, name: string): string | undefined =>
  questionText(question(request), look)
    .split("\n")
    .find((one) => one.startsWith(`${name} `))
    ?.slice(name.length)
    .trim();

describe("the text of a question", () => {
  it.each([
    ["src", `${ROOT}/src`],
    ["src/βάθος", `${ROOT}/src/βάθος`],
    ["../άλλο", `${ROOT}/../άλλο`],
    ["/opt/work", "/opt/work"],
    [".", ROOT],
    [undefined, ROOT],
  ])("names the folder in which the command runs: %s", (folder, where) => {
    const command = { shell: "rm -f *.txt" };
    expect(line(folder === undefined ? { command } : { command, folder }, "where")).toBe(where);
  });

  it("writes out what nobody would see, in the command and in the folder", () => {
    const request = {
      command: { shell: "git push ma\u200din\u3164\u00a0--force" },
      folder: "s\u200brc",
    };
    expect(line(request, "command")).toBe("git push ma‹U+200D›in‹U+3164›‹U+00A0›--force");
    expect(line(request, "where")).toBe(`${ROOT}/s‹U+200B›rc`);
  });

  it("does the same for a question that lives only in the program that works", async () => {
    const texts: string[] = [];
    const sitting: RunApproverOptions["sitting"] = {
      ask: async (text) => {
        texts.push(text);
        return false;
      },
    };
    const options = { sitting, look, note: () => undefined, tell: async () => undefined };
    const approver = new RunApprover({ ...options, patienceMs: 0 } as never);
    const request = { paths: [`${ROOT}/a\u3164.txt`] };
    const asked = { tool: "write", summary: "write a\u3164.txt", reason: "", request };
    const answer = await approver.ask(
      { ...asked, inKernel: false } as never,
      new AbortController().signal,
    );
    expect(answer.yes).toBe(false);
    expect(texts.join()).toContain("write a‹U+3164›.txt");
    expect(texts.join()).toContain(`${ROOT}/a‹U+3164›.txt`);
  });
});
