/**
 * The frame of a preview, from the side of the server (plan H13 "Trust in previews"): who gets an address, who may open it, how often, and
 * what the answer lets a browser do. What a browser really does with hostile content is shown in `apps/web/e2e/preview.spec.ts`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { WebOptions } from "../src/server.ts";
import type { NewPreview, PreviewWish } from "../src/wire.ts";
import { homeSend, Phone, testCertificate, typeWords } from "./support/home.ts";
import { Lab } from "./support/lab.ts";
import { ALL, Browser, BUILT, builtProgram, codeOf, dataOf, send } from "./support/web.ts";

const SECRET = "κλειδί-kept-by-the-kernel-6204";
let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
  await lab.at.owner.call("trust.secret_set", { name: "probe", value: SECRET });
});
afterAll(() => lab.close());
const serve = (given: Partial<WebOptions> = {}) => lab.serve(given);

const wish = (part: Partial<PreviewWish> = {}): PreviewWish => ({
  ...{ kind: "html", text: "<p>γεια</p>", theme: "dark", language: "el" },
  ...part,
});

/** As a browser opens a frame: with its cookie, and without the token of the page. */
const frame = (browser: Browser, path: string, headers = {}) =>
  send(browser.server, "GET", path, {
    ...{ cookie: browser.cookie, "sec-fetch-site": "same-origin", "sec-fetch-dest": "iframe" },
    ...headers,
  });
const NONE = "ERR_NOT_FOUND";
const policyOf = (answer: { headers: Readonly<Record<string, unknown>> }) =>
  new Map(
    String(answer.headers["content-security-policy"])
      .split("; ")
      .map((rule) => [rule.split(" ")[0], rule.split(" ").slice(1)] as const),
  );

describe("the address of a preview", () => {
  it("is given once, and the document behind it lives in a sandbox without a network", async () => {
    const browser = await Browser.signIn(await serve({ page: BUILT }), ALL);
    const asked = await browser.post("/files/preview", wish());
    expect(asked.status).toBe(201);
    const { path } = dataOf<NewPreview>(asked);
    expect(path).toMatch(/^\/api\/v1\/files\/preview\/[\w-]{32}$/);

    const shown = await frame(browser, path);
    expect(shown.status).toBe(200);
    expect(shown.headers["content-type"]).toMatch(/^text\/html/);
    expect(shown.headers["cache-control"]).toBe("no-store");
    expect(shown.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(shown.headers["referrer-policy"]).toBe("no-referrer");
    const policy = policyOf(shown);
    expect(policy.get("sandbox")).toEqual(["allow-scripts"]);
    expect(policy.get("default-src")).toEqual(["'none'"]);
    expect(policy.get("form-action")).toEqual(["'none'"]);
    expect(policy.get("base-uri")).toEqual(["'none'"]);
    expect(policy.get("frame-ancestors")).toEqual(["'self'"]);
    // Nothing in the whole policy names an address, also not this server.
    const sources = [...policy].filter(
      ([name]) => name !== "sandbox" && name !== "frame-ancestors",
    );
    for (const [name, values] of sources)
      for (const value of values)
        expect(["'none'", "data:", "'unsafe-inline'"], `${name} ${value}`).toContain(
          value.replace(/^'nonce-[\w+/=]{24}'$/, "'none'"),
        );
    expect(policy.get("script-src")).toEqual([expect.stringMatching(/^'nonce-/)]);
    // Calls between browsers stand in no such policy, and in this one there are no addresses at all.
    expect(shown.headers["connection-allowlist"]).toBe("()");
    expect(shown.headers["document-isolation-policy"]).toBe("isolate-and-require-corp");

    expect(codeOf(await frame(browser, path))).toBe("ERR_NOT_FOUND");
  });

  it("gives every document another word for its scripts, and the text cannot end the place where it stands", async () => {
    const browser = await Browser.signIn(await serve({ page: BUILT }), ALL);
    const text = `</script><script>alert(1)</script><!--<script>\u2028${"Ω".repeat(3)}`;
    const words = new Set<string>();
    for (let at = 0; at < 2; at++) {
      const { path } = dataOf<NewPreview>(await browser.post("/files/preview", wish({ text })));
      const { text: body, headers } = await frame(browser, path);
      const word = /'nonce-([^']+)'/.exec(String(headers["content-security-policy"]))?.[1] ?? "";
      words.add(word);
      expect(body).not.toContain("alert(1)</script>");
      expect(body.match(/<script\b[^>]*>/g)).toEqual([
        `<script nonce="${word}">`,
        '<script type="application/json" id="wish">',
        `<script nonce="${word}">`,
      ]);
      const data = /id="wish">([^<]*)<\/script>/.exec(body)?.[1] ?? "";
      expect(JSON.parse(data)).toEqual(wish({ text }));
    }
    expect(words.size).toBe(2);
  });

  it("brings the program for diagrams only when there is one", async () => {
    const browser = await Browser.signIn(await serve({ page: BUILT }), ALL);
    const has = async (part: Partial<PreviewWish>) => {
      const { path } = dataOf<NewPreview>(await browser.post("/files/preview", wish(part)));
      return (await frame(browser, path)).text.includes("diagrams();");
    };
    expect(await has({ kind: "mermaid", text: "graph TD; A-->B" })).toBe(true);
    expect(await has({ kind: "markdown", text: "# α\n```mermaid\ngraph TD\n```" })).toBe(true);
    expect(await has({ kind: "markdown", text: "# α" })).toBe(false);
    expect(await has({ kind: "html", text: "```mermaid" })).toBe(false);
  });

  it("belongs to the session that has asked for it", async () => {
    const server = await serve({ page: BUILT });
    const [one, two] = [await Browser.signIn(server, ALL), await Browser.signIn(server, ALL)];
    const ask = async () => dataOf<NewPreview>(await one.post("/files/preview", wish())).path;
    expect((await frame(two, await ask())).status).toBe(404);
    expect((await frame(one, await ask(), { cookie: undefined })).status).toBe(404);
    // Another page that knows the address still cannot put it anywhere: the browser says where the request comes from.
    const foreign = await frame(one, await ask(), { "sec-fetch-site": "cross-site" });
    expect([foreign.status, codeOf(foreign)]).toEqual([403, "ERR_ORIGIN"]);
    // Somebody who has asked with the wrong cookie has used the address up.
    const used = await ask();
    await frame(two, used);
    expect((await frame(one, used)).status).toBe(404);
  });

  it("is worth nothing after a while, and only so many wait at once", async () => {
    let now = 1_000_000;
    const server = await serve({ page: BUILT, now: () => now });
    const browser = await Browser.signIn(server, ALL);
    const late = dataOf<NewPreview>(await browser.post("/files/preview", wish())).path;
    now += 15_000;
    expect((await frame(browser, late)).status).toBe(404);
    const answers = [];
    for (let at = 0; at < 17; at++) answers.push(await browser.post("/files/preview", wish()));
    expect(answers.map(({ status }) => status)).toEqual([...Array(16).fill(201), 429]);
    now += 15_000;
    expect((await browser.post("/files/preview", wish())).status).toBe(201);
  });

  it("is refused for what is no preview, and for somebody who has not signed in", async () => {
    const server = await serve({ page: BUILT });
    const browser = await Browser.signIn(server, ALL);
    const wrong: readonly object[] = [
      { ...wish(), kind: "pdf" },
      { ...wish(), text: "" },
      { ...wish(), text: "x".repeat(200_001) },
      { ...wish(), theme: "blue" },
      { ...wish(), language: "de" },
      { ...wish(), scripts: true },
    ];
    for (const body of wrong)
      expect((await browser.post("/files/preview", body)).status, JSON.stringify(body)).toBe(400);
    const stranger = await send(
      server,
      "POST",
      "/api/v1/files/preview",
      { origin: server.origin, "content-type": "application/json" },
      JSON.stringify(wish()),
    );
    expect(stranger.status).toBe(401);
  });

  it("says that a build has no previews, and never sends a program that could end its own place", async () => {
    const without = await Browser.signIn(await serve(), ALL);
    const missing = await without.post("/files/preview", wish());
    expect([missing.status, codeOf(missing)]).toEqual([501, "ERR_UNAVAILABLE"]);
    const broken = new Map([...BUILT, ["/frame/frame.js", builtProgram('x("</script>")')]]);
    const browser = await Browser.signIn(await serve({ page: broken }), ALL);
    expect((await browser.post("/files/preview", wish())).status).toBe(501);
  });
});

describe("who gets no preview, and what no preview shows", () => {
  it("a stored secret is in no document, also when the page itself has sent it", async () => {
    const browser = await Browser.signIn(await serve({ page: BUILT }), ALL);
    for (const kind of ["html", "svg", "markdown", "mermaid"] as const) {
      const text = `<b>πριν ${SECRET} μετά</b>`;
      const { path } = dataOf<NewPreview>(
        await browser.post("/files/preview", wish({ kind, text })),
      );
      const shown = await frame(browser, path);
      expect(shown.status, kind).toBe(200);
      expect(shown.text, kind).toContain("πριν *** μετά");
      expect(shown.text, kind).not.toContain(SECRET);
    }
  });

  it("without the kernel nobody can say what is secret, so there is no document", async () => {
    const { openSystem: _none, ...ports } = lab.ports;
    const browser = await Browser.signIn(await serve({ page: BUILT, ports }), ALL);
    const refused = await browser.post("/files/preview", wish());
    expect([refused.status, codeOf(refused)]).toEqual([503, "ERR_UNAVAILABLE"]);
  });

  it("one word too many in an address is refused, and the preview can still be opened", async () => {
    const browser = await Browser.signIn(await serve({ page: BUILT }), ALL);
    const { path } = dataOf<NewPreview>(await browser.post("/files/preview", wish()));
    const more = await frame(browser, `${path}?theme=light`);
    expect([more.status, codeOf(more)]).toEqual([400, "ERR_INVALID_REQUEST"]);
    expect(more.headers["content-security-policy"]).toContain("script-src 'self'");
    expect((await browser.change("POST", "/files/preview?kind=html", wish())).status).toBe(400);
    expect((await frame(browser, path)).status).toBe(200);
  });

  it("a paired phone does not hear that there are previews, nor words that a run did not read", async () => {
    const certificate = testCertificate();
    const { cert, key } = certificate;
    const home = { address: "127.0.0.1", port: 0, cert, key };
    const server = await serve({ page: BUILT, home });
    const owner = await Browser.signIn(server, ALL);
    const { words } = dataOf<{ words: string }>(await owner.post("/devices/pair", {}));
    const phone = new Phone(server, certificate, await typeWords(server, certificate, words));
    await lab.run("run-of-the-owner");
    const asked = [
      await phone.ask("POST", "/files/preview", wish()),
      await phone.ask("GET", "/files/tree?run=run-of-the-owner"),
      await phone.ask("GET", "/runs/run-of-the-owner/unread"),
      await phone.ask("POST", "/runs/run-of-the-owner/unread/forget", {
        ...{ command_id: "cmd-phone-forgets", message_id: "x" },
      }),
    ];
    for (const answer of asked) expect([answer.status, codeOf(answer)]).toEqual([404, NONE]);
    // The address of a preview of the owner is worth nothing at the other listener, also with the cookie of the owner.
    const { path } = dataOf<NewPreview>(await owner.post("/files/preview", wish()));
    const elsewhere = await homeSend(server, certificate, "GET", path, { cookie: owner.cookie });
    expect([elsewhere.status, codeOf(elsewhere)]).toEqual([404, NONE]);
    expect((await frame(owner, path)).status).toBe(200);
  });
});

describe("the page itself", () => {
  it("may open frames of its own server only, and nobody may open the page in one", async () => {
    const server = await serve({ page: BUILT });
    const policy = policyOf(await send(server, "GET", "/"));
    expect(policy.get("frame-src")).toEqual(["'self'"]);
    expect(policy.get("frame-ancestors")).toEqual(["'none'"]);
  });
});
