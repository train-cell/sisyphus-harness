/** Which question is about files that a tool is about to change (D240). The kernel writes the record; what stands in the payload is looked at. */
import { expect, it } from "vitest";
import { type ApprovalQuestion, askedFiles } from "../../src/index.ts";

type Record = ApprovalQuestion["approval"];
const record = (scopes: unknown, payload: unknown) => ({ scopes, payload }) as unknown as Record;

const file = {
  ...{ path: "a.md", before_sha256: null, after_sha256: "f".repeat(64) },
  ...{ added: 1, removed: 0, missing: 0, partial: 0, why: null },
};
const change = { tool: "write", files: [file], lines: "0".repeat(64) };

it("names the files only when the question asks to write them", () => {
  expect(askedFiles(record(["fs_write"], { file_change: change }))).toEqual(change);
  for (const scopes of [["process_exec"], ["fs_read"], [], [{ fs_write: true }]])
    expect(askedFiles(record(scopes, { file_change: change }))).toBeNull();
  const wrong = [{}, { file_change: null }, { file_change: { files: "a.md" } }];
  for (const payload of [...wrong, { file_change: { ...change, lines: null } }])
    expect(askedFiles(record(["fs_write"], payload)), JSON.stringify(payload)).toBeNull();
});
