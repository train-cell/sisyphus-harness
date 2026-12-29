/** What a surface shows of a question about files: the lines of the kernel, without keys, and a word when something is not there (D240). */
import { type KernelClient, KernelError } from "@harness/protocol";
import { expect, it } from "vitest";
import { type AskedLine, filesAsked, isWhole } from "../src/run/asked-lines.ts";
import { keyOf } from "./support/made-up-key.ts";

const line = (text: string): AskedLine => ({ sign: "+", old: null, now: 1, text });

/** stands in: the store of the kernel, which gives one blob in pieces of its own size. */
function storeOf(content: unknown, redacted = false): Pick<KernelClient, "call"> {
  const bytes = Buffer.from(JSON.stringify(content));
  // stands in: the same store, for its one method.
  const call = async (method: string, { offset }: { offset: number }) => {
    expect(method).toBe("store.get_blob");
    const part = bytes.subarray(offset, offset + 7);
    return { data_hex: part.toString("hex"), length: part.length, total: bytes.length, redacted };
  };
  return { call } as unknown as Pick<KernelClient, "call">;
}

const file = (path: string, more: object = {}) => ({
  ...{ path, before_sha256: null, after_sha256: "a".repeat(64), added: 1, removed: 0 },
  ...{ missing: 0, partial: 0, why: null, ...more },
});
const about = (files: readonly unknown[], scopes: readonly string[] = ["fs_write"]) =>
  ({
    ...{ project_id: "demo", scopes },
    payload: { file_change: { tool: "write", files, lines: "b".repeat(64) } },
  }) as never;

it("gives each file with its own lines", async () => {
  const kernel = storeOf([
    { path: "a.md", lines: [line("ένα")] },
    { path: "b.md", lines: [] },
  ]);
  const files = await filesAsked(kernel, about([file("a.md"), file("b.md", { why: "private" })]));
  expect(files?.map(({ path, lines }) => [path, lines.map(({ text }) => text)])).toEqual([
    ["a.md", ["ένα"]],
    ["b.md", []],
  ]);
  expect(await filesAsked(kernel, about([file("a.md")], ["process_exec"]))).toBeNull();
  await expect(filesAsked(kernel, about([file("other.md")]))).rejects.toThrow("another question");
});

it("takes out what has the form of a key, and says that these lines are not whole", async () => {
  const token = `ghp_${"a1".repeat(18)}`;
  const key = keyOf();
  const texts = ["before", ...key, `token = ${token}`, "after"];
  const kernel = storeOf([{ path: "a.md", lines: texts.map(line) }]);
  const [found] = (await filesAsked(kernel, about([file("a.md")]))) ?? [];
  const seen = found?.lines.map(({ text }) => text) ?? [];
  expect(seen).toHaveLength(texts.length);
  expect([seen[0], seen.at(-2), seen.at(-1)]).toEqual(["before", "token = [key removed]", "after"]);
  for (const one of key) expect(seen.join("\n")).not.toContain(one);
  expect(found?.partial).toBe(key.length + 1);
});

it("says how many lines there are when the store does not give them, and no more", async () => {
  // stands in: a kernel that has no such content any more, or that is gone.
  const refuses = (outcome: "answered" | "unknown_outcome") =>
    ({
      // stands in: a store without the content, or a line to it that is cut.
      call: async () => {
        throw new KernelError({ code: "ERR_NOT_FOUND", message: "no such blob", outcome });
      },
    }) as unknown as Pick<KernelClient, "call">;
  const asked = about([file("a.md", { added: 3, removed: 2 }), file("b.md", { added: 0 })]);
  const files = (await filesAsked(refuses("answered"), asked)) ?? [];
  expect(files.map(({ missing, lines }) => [missing, lines])).toEqual([
    [5, []],
    [1, []],
  ]);
  expect(isWhole(files)).toBe(false);
  // Whoever does not know what the kernel has says nothing about it.
  await expect(filesAsked(refuses("unknown_outcome"), asked)).rejects.toThrow("no such blob");
});

it("is whole only when every line of every file is there", async () => {
  const whole = [file("a.md"), file("b.md")] as never;
  expect(isWhole(whole)).toBe(true);
  for (const less of [{ missing: 1 }, { partial: 1 }, { why: "too_large" }])
    expect(isWhole([file("a.md"), file("b.md", less)] as never)).toBe(false);
  // The store covers a secret that was stored after the question, in the name of a file as well.
  const covered = storeOf([{ path: "****.md", lines: [line("****")] }], true);
  const [hidden] = (await filesAsked(covered, about([file("abcd.md")]))) ?? [];
  expect(hidden).toMatchObject({ path: "****.md", lines: [{ text: "****" }], partial: 1 });
  await expect(filesAsked(covered, about([file("a.md"), file("b.md")]))).rejects.toThrow("another");
  const kernel = storeOf([{ path: "a.md", lines: [line("****")] }], true);
  expect(isWhole((await filesAsked(kernel, about([file("a.md")]))) ?? [])).toBe(false);
});
