/**
 * One table for every place that reads an address (plan §5.4, H4): the same spelling of this computer gets the same answer in the model file, for a
 * server of tools, in its sign-in, in the tool `web`, in the browser and for the question which model is loaded. An address that one part takes for
 * this computer and another for somebody else would leave without encryption, without a price or without the question of the person.
 */
import { decide, NOTHING_ALLOWED } from "@harness/browser";
import { type HereAs, thisComputer } from "@harness/runtime";
import { describe, expect, it } from "vitest";
import { checkSettings } from "../../mcp/src/settings.ts";
import { mayBeAsked } from "../../mcp/src/sign-in.ts";
import { loadedOn, readFacts } from "../../router/src/index.ts";
import { isLoopback, modelsIn } from "../src/models/settings.ts";
import { isHere } from "../src/trace/place.ts";

const TABLE: readonly (readonly [host: string, HereAs | null])[] = [
  ["127.0.0.1", "number"],
  ["[::1]", "number"],
  // `URL` has one form for these, so nobody after it sees another one.
  ["[0:0:0:0:0:0:0:1]", "number"],
  ["127.1", "number"],
  ["127.0.0.1.", "number"],
  ["2130706433", "number"],
  ["0x7f.1", "number"],
  ["１２７.0.0.1", "number"],
  ["localhost", "usual"],
  ["LOCALHOST", "usual"],
  ["ⓛocalhost", "usual"],
  ["127.8.9.1", "usual"],
  ["localhost.", "other"],
  ["localhost..", "other"],
  ["127.0.0.1..", "other"],
  ["app.localhost", "other"],
  ["app.localhost.", "other"],
  ["0.0.0.0", "other"],
  ["0", "other"],
  ["[::]", "other"],
  ["[::ffff:127.0.0.1]", "other"],
  ["[::ffff:0.0.0.0]", "other"],
  ["[64:ff9b::127.0.0.1]", "other"],
  ["localhost.example.com", null],
  ["127.0.0.1.example.com", null],
  ["notlocalhost", null],
  // Whoever keeps the names of a network says where a name leads.
  ["my-computer.local", null],
  ["10.0.0.1", null],
  ["128.0.0.1", null],
  ["[::2]", null],
  ["[::ffff:10.0.0.1]", null],
];

const says = (what: () => unknown): string => {
  try {
    what();
    return "fine";
  } catch (error) {
    return String((error as Error).message);
  }
};
const parsed = (host: string) => new URL(`http://${host}:9/v1`).hostname;
const place = (host: string) => ({
  provider: "here",
  baseUrl: `http://${host}:9/v1`,
  modelId: "m",
});
const asModel = (scheme: string, host: string) =>
  says(() =>
    modelsIn(
      JSON.stringify({
        providers: [
          {
            ...{ id: "here", dialect: "openai", base_url: `${scheme}://${host}:9/v1` },
            models: [{ id: "m" }],
          },
        ],
      }),
    ),
  );
const asServer = (scheme: string, host: string) =>
  says(() => checkSettings({ kind: "http", name: "demo", url: `${scheme}://${host}:9/mcp` }));

describe.each(TABLE)("%s", (host, as) => {
  it(`is ${as === null ? "no spelling of this computer" : `this computer: ${as}`}`, () => {
    expect(thisComputer(parsed(host))).toBe(as);
    expect(isLoopback(new URL(`http://${host}:9/v1`))).toBe(as === "number" || as === "usual");
  });

  it("has the same answer in the file of the models and for a server of tools", () => {
    if (as === null) {
      expect(asModel("http", host)).toContain("needs https");
      expect(asServer("http", host)).toContain("needs https");
      expect(asServer("https", host)).toBe("fine");
    } else if (as === "other") {
      // Also with encryption: nobody could say to whom it goes.
      for (const scheme of ["http", "https"]) {
        expect(asModel(scheme, host)).toContain("write 127.0.0.1 for this computer");
        expect(asServer(scheme, host)).toContain("write 127.0.0.1 for this computer");
      }
    } else {
      expect(asServer("http", host)).toBe("fine");
    }
  });

  it("is refused to a page and to the tool web, and is no address that a server elsewhere may name", () => {
    const answer = decide(`http://${host}:9/`, NOTHING_ALLOWED);
    if (as === null) {
      expect(answer.allowed || /private|reserved/.test(answer.reason)).toBe(true);
      return;
    }
    expect(answer).toMatchObject({ allowed: false });
    expect(answer.allowed ? "" : answer.reason).toMatch(/^(?:loopback|unspecified) address/);
    const elsewhere = new URL("https://tools.example/mcp");
    expect(says(() => mayBeAsked(`https://${host}:9/authorize`, elsewhere))).toContain("sign-in");
  });

  it("is asked for its models only as a number or as localhost, and for what is loaded only as the kernel's number", async () => {
    const signal = AbortSignal.timeout(20_000);
    const { family } = await readFacts(place(host), signal);
    expect(family === "remote").toBe(as === null || as === "other");
    const { state } = await loadedOn(place(host), signal);
    expect(state === "not_asked").toBe(as !== "number");
    expect(isHere(new URL(`http://${host}:9`).host)).toBe(as === "number");
  });
});
