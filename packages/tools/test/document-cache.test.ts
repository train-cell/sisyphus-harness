/**
 * The text of the last documents of a run is kept in memory, keyed by the digest of their bytes, within a bound of documents and of bytes
 * of text. The reader here is a counting stand-in for the program that parses a document, which is outside this code.
 */
import { describe, expect, it } from "vitest";
import type { DocumentReader } from "../src/files/document.ts";
import { withDocumentCache } from "../src/files/document-cache.ts";

function countingReader(size = 10): { reader: DocumentReader; runs: () => number } {
  let runs = 0;
  // stands in: the program that parses a document. What counts here is how often it is asked.
  const reader: DocumentReader = async (bytes) => {
    runs += 1;
    return { text: `${bytes.toString("utf8")}`.padEnd(size, "."), notes: [] };
  };
  // watches: how often the reader above was asked
  return { reader, runs: () => runs };
}

const signal = new AbortController().signal;
const bytesOf = (text: string) => Buffer.from(text, "utf8");

describe("the text of a document in memory", () => {
  it("is not parsed again for the same bytes", async () => {
    const counted = countingReader();
    const reading = withDocumentCache(counted.reader);
    const first = await reading(bytesOf("a"), signal);
    expect(await reading(bytesOf("a"), signal)).toEqual(first);
    expect(counted.runs()).toBe(1);
  });

  it("is parsed again for other bytes", async () => {
    const counted = countingReader();
    const reading = withDocumentCache(counted.reader);
    await reading(bytesOf("a"), signal);
    await reading(bytesOf("b"), signal);
    expect(counted.runs()).toBe(2);
  });

  it("keeps the last few documents only: the oldest one is parsed again", async () => {
    const counted = countingReader();
    const reading = withDocumentCache(counted.reader, { documents: 2, bytes: 1_000 });
    await reading(bytesOf("a"), signal);
    await reading(bytesOf("b"), signal);
    await reading(bytesOf("c"), signal);
    expect(counted.runs()).toBe(3);
    await reading(bytesOf("c"), signal);
    await reading(bytesOf("b"), signal);
    expect(counted.runs()).toBe(3);
    await reading(bytesOf("a"), signal);
    expect(counted.runs()).toBe(4);
  });

  it("keeps a document that is read again longer than one that is not", async () => {
    const counted = countingReader();
    const reading = withDocumentCache(counted.reader, { documents: 2, bytes: 1_000 });
    await reading(bytesOf("a"), signal);
    await reading(bytesOf("b"), signal);
    await reading(bytesOf("a"), signal);
    await reading(bytesOf("c"), signal);
    expect(counted.runs()).toBe(3);
    await reading(bytesOf("a"), signal);
    expect(counted.runs()).toBe(3);
    await reading(bytesOf("b"), signal);
    expect(counted.runs()).toBe(4);
  });

  it("a text over the bound does not push the others out", async () => {
    let runs = 0;
    const reading = withDocumentCache(
      async (bytes) => {
        runs += 1;
        return {
          text: bytes.toString("utf8").padEnd(bytes.length > 10 ? 200 : 40, "."),
          notes: [],
        };
      },
      { documents: 10, bytes: 100 },
    );
    await reading(bytesOf("a"), signal);
    await reading(bytesOf("b"), signal);
    await reading(bytesOf("a-long-document"), signal);
    expect(runs).toBe(3);
    await reading(bytesOf("a"), signal);
    await reading(bytesOf("b"), signal);
    expect(runs).toBe(3);
  });

  it("keeps no more text than its bound in bytes, and a text over the bound is not kept at all", async () => {
    const counted = countingReader(40);
    const reading = withDocumentCache(counted.reader, { documents: 10, bytes: 100 });
    await reading(bytesOf("a"), signal);
    await reading(bytesOf("b"), signal);
    await reading(bytesOf("c"), signal);
    expect(counted.runs()).toBe(3);
    await reading(bytesOf("c"), signal);
    expect(counted.runs()).toBe(3);
    await reading(bytesOf("a"), signal);
    expect(counted.runs()).toBe(4);
    const big = countingReader(200);
    const never = withDocumentCache(big.reader, { documents: 10, bytes: 100 });
    await never(bytesOf("big"), signal);
    await never(bytesOf("big"), signal);
    expect(big.runs()).toBe(2);
  });
});
