/** What the end of a job says about its output: to the model, and in the event that stands in the record for ever (plan §7.6). */
import { describe, expect, it } from "vitest";
import { jobEventOf, jobReport, readJobEnd } from "../../src/jobs/report.ts";

const ended = (tail: string) => ({
  ...{ kind: "job", job_id: "job-7", run_id: "run-1", title: "shell: make", end: "exited" },
  ...{ code: 0, duration_ms: 1_200, log_bytes: 40, tail },
});
const lastLine = (tail: string) => jobEventOf(readJobEnd(ended(tail))).last_line;

describe("the last line of a job", () => {
  it.each([
    ["the last one with words", "one\ntwo\n\n  \n", "two"],
    ["of a line that was written over and over, the end", "σώμα\r10%\r20%\rτέλος\n", "τέλος"],
    ["a line that ends as on Windows", "one\r\ntwo\r\n", "two"],
    [
      "without colors and orders to the terminal",
      "\u001b[1;31mκόκκινο\u001b[0m\u001b]0;τίτλος\u0007\u0007",
      "κόκκινο",
    ],
    ["without signs that a terminal obeys", "a\u0008\u009bb", "ab"],
  ])("is %s", (_, tail, line) => {
    expect(lastLine(tail)).toBe(line);
  });

  it("has at most 200 letters, and none of them is half a letter", () => {
    const line = String(lastLine("👩".repeat(300)));
    expect([...line]).toHaveLength(200);
    expect(line.isWellFormed()).toBe(true);
  });

  it("is not there when the job has printed nothing that can be read", () => {
    expect(jobEventOf(readJobEnd(ended("\u001b[2J\r\n \r")))).not.toHaveProperty("last_line");
  });
});

describe("a credential in the output of a job, or in its command", () => {
  it("comes neither into the report for the model nor into the event", () => {
    const redact = (text: string) => text.replaceAll("s3cret", "[key removed]");
    const job = readJobEnd({ ...ended("the key is s3cret"), title: "shell: curl s3cret" }, redact);
    expect(jobReport(job)).toContain("the key is [key removed]");
    expect(jobReport(job) + JSON.stringify(jobEventOf(job))).not.toContain("s3cret");
  });
});
