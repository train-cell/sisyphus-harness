/** Standard Webhooks signatures (plan H9): HMAC-SHA256 over id, time and the exact raw body, with a window of five minutes. */
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { keyOf, sign, verify } from "../../src/webhooks/signature.ts";

const secretText = `whsec_${randomBytes(24).toString("base64")}`;
const key = keyOf(secretText);
const NOW = 1_798_000_000;

describe("Standard Webhooks signature", () => {
  it("accepts a signed body in Greek, English and mixed text, with the exact bytes", () => {
    const body = Buffer.from('{"text":"Καλημέρα, good morning, ναι"}', "utf8");
    const signature = sign(key, "msg_1", String(NOW), body);
    expect(() =>
      verify({ id: "msg_1", timestamp: String(NOW), body, signatures: signature }, [key], NOW),
    ).not.toThrow();
  });

  it("accepts a header that carries several signatures, and a body signed with any of several keys (rotation)", () => {
    const old = keyOf(`whsec_${randomBytes(24).toString("base64")}`);
    const body = Buffer.from('{"rotated":true}');
    const both = `${sign(old, "msg_2", String(NOW), body)} ${sign(key, "msg_2", String(NOW), body)}`;
    expect(() =>
      verify({ id: "msg_2", timestamp: String(NOW), body, signatures: both }, [key], NOW),
    ).not.toThrow();
    expect(() =>
      verify(
        {
          id: "msg_2",
          timestamp: String(NOW),
          body,
          signatures: sign(old, "msg_2", String(NOW), body),
        },
        [key, old],
        NOW,
      ),
    ).not.toThrow();
  });

  it("refuses a body that changed by one byte, a changed id and a changed time", () => {
    const body = Buffer.from('{"amount":10}');
    const signature = sign(key, "msg_3", String(NOW), body);
    const check = (id: string, timestamp: string, raw: Buffer) =>
      verify({ id, timestamp, body: raw, signatures: signature }, [key], NOW);
    expect(() => check("msg_3", String(NOW), Buffer.from('{"amount":11}'))).toThrow(
      /ERR_WEBHOOK_SIGNATURE/,
    );
    expect(() => check("msg_4", String(NOW), body)).toThrow(/ERR_WEBHOOK_SIGNATURE/);
    expect(() => check("msg_3", String(NOW + 1), body)).toThrow(/ERR_WEBHOOK_SIGNATURE/);
  });

  it("refuses a signature from another key, a wrong version and a signature that is not base64", () => {
    const other = keyOf(`whsec_${randomBytes(24).toString("base64")}`);
    const body = Buffer.from("{}");
    const wrongKey = sign(other, "msg_5", String(NOW), body);
    const wrongVersion = wrongKey.replace(/^v1,/, "v2,");
    for (const signatures of [wrongKey, wrongVersion, "v1,not base64!", "garbage", ""]) {
      expect(() =>
        verify({ id: "msg_5", timestamp: String(NOW), body, signatures }, [key], NOW),
      ).toThrow(/ERR_WEBHOOK_SIGNATURE/);
    }
  });

  it("accepts a time five minutes away and refuses one more second, both ways", () => {
    const body = Buffer.from("{}");
    const at = (timestamp: number) => ({
      id: "msg_6",
      timestamp: String(timestamp),
      body,
      signatures: sign(key, "msg_6", String(timestamp), body),
    });
    expect(() => verify(at(NOW - 300), [key], NOW)).not.toThrow();
    expect(() => verify(at(NOW + 300), [key], NOW)).not.toThrow();
    expect(() => verify(at(NOW - 301), [key], NOW)).toThrow(/ERR_WEBHOOK_TIME/);
    expect(() => verify(at(NOW + 301), [key], NOW)).toThrow(/ERR_WEBHOOK_TIME/);
  });

  it("refuses a timestamp that is not a number of seconds", () => {
    const body = Buffer.from("{}");
    for (const timestamp of ["", "12.5", "-1", "2026-12-24", " 1798000000"]) {
      expect(() =>
        verify({ id: "msg_7", timestamp, body, signatures: "v1,AAAA" }, [key], NOW),
      ).toThrow(/ERR_WEBHOOK_HEADERS/);
    }
  });

  it("refuses a secret that is not in the Standard Webhooks form", () => {
    expect(() => keyOf("plain-secret")).toThrow(/ERR_WEBHOOK_SECRET/);
    expect(() => keyOf("whsec_")).toThrow(/ERR_WEBHOOK_SECRET/);
  });
});
