import { describe, expect, it } from "vitest";
import { checkLine, run } from "../src/contract-check-cli.ts";

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

describe("contract-check line protocol", () => {
  it("writes the refusal lines", () => {
    expect(checkLine(encode('{"type":"Nope","value":1}'))).toBe(
      '{"code":"ERR_UNKNOWN_TYPE","ok":false,"path":""}',
    );
    expect(checkLine(encode("[1]"))).toBe('{"code":"ERR_SCHEMA_TYPE","ok":false,"path":""}');
    expect(checkLine(encode('{"value":1}'))).toBe(
      '{"code":"ERR_SCHEMA_REQUIRED","ok":false,"path":""}',
    );
    expect(checkLine(encode('{"type":5,"value":1}'))).toBe(
      '{"code":"ERR_SCHEMA_TYPE","ok":false,"path":"/type"}',
    );
    expect(checkLine(new Uint8Array([0xff, 0xfe]))).toBe(
      '{"code":"ERR_JSON_UNICODE","ok":false,"path":""}',
    );
  });

  it("does not skip a byte order mark, because it is not JSON whitespace", () => {
    expect(checkLine(encode('\ufeff{"type":"Id","value":"a"}'))).toBe(
      '{"code":"ERR_JSON_SYNTAX","ok":false,"path":""}',
    );
  });

  it("skips blank lines", () => {
    expect(run(encode('\n  \t\r\n{"type":"Nope","value":1}\n'))).toEqual([
      '{"code":"ERR_UNKNOWN_TYPE","ok":false,"path":""}',
    ]);
  });
});
