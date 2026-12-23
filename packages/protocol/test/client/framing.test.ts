import { describe, expect, it } from "vitest";

import { KernelError } from "../../src/client/errors.ts";
import { LineSplitter, MAX_LINE_BYTES } from "../../src/client/framing.ts";

const decode = (lines: Buffer[]): string[] => lines.map((line) => line.toString("utf8"));

describe("line splitting", () => {
  it("joins lines that arrive in pieces", () => {
    const splitter = new LineSplitter();
    expect(decode(splitter.push(Buffer.from('{"a":1}\n{"b"')))).toEqual(['{"a":1}']);
    expect(decode(splitter.push(Buffer.from(":2}\n")))).toEqual(['{"b":2}']);
  });

  it("keeps a Greek letter whole when its bytes arrive in two pieces", () => {
    const bytes = Buffer.from('{"goal":"Σ"}\n', "utf8");
    const cut = bytes.indexOf(0xce) + 1;
    const splitter = new LineSplitter();
    expect(splitter.push(bytes.subarray(0, cut))).toEqual([]);
    expect(decode(splitter.push(bytes.subarray(cut)))).toEqual(['{"goal":"Σ"}']);
  });

  it("accepts a line of exactly 4 MiB and refuses one byte more", () => {
    const line = (size: number): Buffer =>
      Buffer.concat([Buffer.alloc(size, 0x61), Buffer.from("\n")]);
    const splitter = new LineSplitter();
    expect(splitter.push(line(MAX_LINE_BYTES))).toHaveLength(1);
    const refused = (() => {
      try {
        new LineSplitter().push(line(MAX_LINE_BYTES + 1));
        return null;
      } catch (caught) {
        return caught;
      }
    })();
    expect(refused).toBeInstanceOf(KernelError);
    expect((refused as KernelError).code).toBe("ERR_ANSWER_TOO_LARGE");
    expect((refused as KernelError).outcome).toBe("unknown_outcome");
  });

  it("refuses a line that grows past the limit before its newline comes", () => {
    const splitter = new LineSplitter();
    splitter.push(Buffer.alloc(MAX_LINE_BYTES, 0x61));
    expect(() => splitter.push(Buffer.from("aa"))).toThrow(KernelError);
  });

  it("reports a half line when the connection ends in the middle of it", () => {
    const splitter = new LineSplitter();
    splitter.push(Buffer.from('{"jsonrpc":"2.0","id":"'));
    const error = (() => {
      try {
        splitter.end();
        return null;
      } catch (caught) {
        return caught;
      }
    })();
    expect((error as KernelError).code).toBe("ERR_CONNECTION_LOST");
    expect((error as KernelError).details).toEqual({ half_line: true });
  });

  it("reports nothing at the end of a clean line", () => {
    const splitter = new LineSplitter();
    splitter.push(Buffer.from("{}\n"));
    expect(() => splitter.end()).not.toThrow();
  });
});
