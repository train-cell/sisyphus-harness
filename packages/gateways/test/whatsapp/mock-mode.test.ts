/**
 * The mock mode of the WhatsApp channel (plan §13, R48): the played transport must be on this computer, and an address that is not is refused
 * before anything is sent. The check reads the address only; the process test of the `gateway` command runs the played transport itself.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GatewayError } from "../../src/core/errors.ts";
import { assertZeroExternalEgress } from "../../src/whatsapp/mock-mode.ts";

interface Egress {
  readonly id: string;
  readonly destination: string;
  readonly kind: "tcp" | "http" | "unix";
  readonly expect: "allowed" | "blocked";
}
/** What the plan allows and blocks in this mode (`evals/contracts`). The case of a socket file is about no address, and this mode takes nothing else. */
const contract = JSON.parse(
  readFileSync(new URL("../../../../evals/contracts/zero-egress.json", import.meta.url), "utf8"),
) as { mode: string; cases: Egress[] };
const addresses = contract.cases.filter(({ kind }) => kind !== "unix");

describe("the mock mode", () => {
  it.each(addresses)("$id: $destination is $expect, as the contract says", (one) => {
    expect(contract.mode).toBe("mock");
    const { destination } = one;
    const url = destination.includes("://") ? destination : `http://${destination}`;
    const attempt = () => assertZeroExternalEgress(url);
    if (one.expect === "allowed") expect(attempt).not.toThrow();
    else expect(attempt).toThrow(expect.objectContaining({ code: "ERR_EGRESS" }));
  });

  it.each(["http://127.0.0.1:9/", "http://localhost:9/", "http://[::1]:9/"])(
    "the played transport at %s is on this computer, and is allowed",
    (url) => {
      expect(() => assertZeroExternalEgress(url)).not.toThrow();
    },
  );

  it.each([
    ["http://example.com/", "example.com"],
    ["http://192.168.1.10:9/", "192.168.1.10"],
    ["https://graph.example.net/send", "graph.example.net"],
  ])("the address %s is refused before anything is sent, and the message names %s", (url, host) => {
    const attempt = () => assertZeroExternalEgress(url);
    expect(attempt).toThrow(GatewayError);
    expect(attempt).toThrow(
      new RegExp(`must be on this computer, and ${host.replaceAll(".", "\\.")} is not`),
    );
  });

  it("an address that cannot be read is refused with a sentence, and nothing is sent", () => {
    expect(() => assertZeroExternalEgress("not an address")).toThrow(/no readable address/);
  });
});
