/** Which question is about a change of the harness itself (D67). Its record is the kernel's; what stands in the payload is looked at. */
import { expect, it } from "vitest";
import { type ApprovalQuestion, askedChange, isWorkingJob } from "../../src/index.ts";

type Record = ApprovalQuestion["approval"];
const record = (scopes: unknown, payload: unknown) => ({ scopes, payload }) as unknown as Record;

it("names the change only when the question is about one", () => {
  const payload = { change: { candidate_id: "cand-1" } };
  expect(askedChange(record(["harness_change"], payload))).toBe("cand-1");
  expect(askedChange(record(["src", "harness_change"], payload))).toBe("cand-1");
  // The merge of a worktree has the same kind. Only the scope tells the two apart.
  for (const scopes of [["src"], [], ["harness_change "], [{ harness_change: true }]])
    expect(askedChange(record(scopes, payload)), JSON.stringify(scopes)).toBeNull();
  for (const wrong of [{}, { change: null }, { change: {} }, { change: { candidate_id: 7 } }])
    expect(askedChange(record(["harness_change"], wrong)), JSON.stringify(wrong)).toBeNull();
});

it("knows a proposed job that works from one that only sends a text, and what it does not know counts as work", () => {
  const does = (kind: unknown) => ({ job: { name: "a" }, does: { kind } });
  const job = ["cron_proposal", "fs_read: ."];
  expect(isWorkingJob(record(job, does("task")))).toBe(true);
  expect(isWorkingJob(record(["cron_proposal"], does("task")))).toBe(true);
  expect(isWorkingJob(record(["cron_proposal"], does("remind")))).toBe(false);
  for (const payload of [{}, { does: null }, does("other"), does(7)])
    expect(isWorkingJob(record(job, payload)), JSON.stringify(payload)).toBe(true);
  // Any other question is about no job, whatever stands in it.
  expect(isWorkingJob(record(["src"], does("task")))).toBe(false);
  expect(isWorkingJob(record([], {}))).toBe(false);
});
