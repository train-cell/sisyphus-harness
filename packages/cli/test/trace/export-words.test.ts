/** What `trace export` says for each code of the kernel: a code without a sentence would reach a person as it is. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exportWords } from "../../src/trace/words.ts";

describe("the words", () => {
  const kernel = (path: string) =>
    readFileSync(new URL(`../../../../crates/${path}`, import.meta.url), "utf8");

  it("has a sentence in both languages for each reason that the kernel gives", () => {
    const text = [
      ...[kernel("harness-kernel/src/methods/trace.rs")],
      ...[kernel("harness-kernel/src/provider/transport.rs")],
    ].join("\n");
    const of = (pattern: RegExp) => [
      ...new Set([...text.matchAll(pattern)].map(([, reason]) => reason ?? "")),
    ];
    const refused = [
      ...of(/Posted::NotSent\("(\w+)"\)/g),
      ...of(/\("refused", [^\n]*Some\("(\w+)"\)\)/g),
    ];
    const unknown = [
      ...of(/Posted::Unknown\([^\n]*, "(\w+)"\)/g),
      ...of(/\("unknown", [^\n]*Some\("(\w+)"\)\)/g),
    ];
    expect(refused.length).toBeGreaterThanOrEqual(7);
    expect(unknown.length).toBeGreaterThanOrEqual(6);
    for (const words of [exportWords("en"), exportWords("el")]) {
      expect(refused.toSorted()).toEqual(Object.keys(words.refused).toSorted());
      expect(unknown.toSorted()).toEqual(Object.keys(words.unknown).toSorted());
      for (const say of [...Object.values(words.refused), ...Object.values(words.unknown)])
        expect(say("otel.example", 418)).toMatch(/^(?!.*undefined).{20,}\.$/su);
    }
  });

  it("has a sentence in both languages for each fault of the file", () => {
    const faults = kernel("harness-guards/src/file.rs");
    const known = [...faults.matchAll(/Self::\w+ => "(\w+)"/g)].map(([, fault]) => fault);
    const own = [...kernel("harness-kernel/src/methods/trace.rs").matchAll(/invalid\(\s*"(\w+)"/g)];
    const ownFaults = [...new Set(own.map(([, fault]) => fault))];
    expect(ownFaults.length).toBeGreaterThanOrEqual(5);
    for (const words of [exportWords("en"), exportWords("el")])
      expect(Object.keys(words.faults).toSorted()).toEqual(
        [...ownFaults, ...known.filter((fault) => fault !== "missing")].toSorted(),
      );
  });
});
