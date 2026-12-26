/** Which question is about a change of the harness itself (D67). Its record is the kernel's; what stands in the payload is looked at. */
import { expect, it } from "vitest";
import { type ApprovalQuestion, askedChange } from "../../src/index.ts";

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
