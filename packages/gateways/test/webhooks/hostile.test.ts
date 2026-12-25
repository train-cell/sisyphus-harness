/**
 * Requests to the webhook receiver that somebody made to break it, as raw bytes over real sockets (plan H9, C). Each is refused with its own
 * code, writes nothing, and the receiver serves the next one.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openHome, outboxRows, type TestHome } from "../support/kernel.ts";
import { type RawReply, raw, requestBytes } from "../support/raw.ts";
import { nowSeconds, openWebhooks, secretFor, sign, turn } from "../support/webhook.ts";

const MOST = 4_096;

interface Attack {
  readonly line?: string;
  readonly id?: string;
  readonly at?: number;
  readonly body?: Buffer | string;
  readonly secret?: string;
  /** Changes the headers after everything was signed. */
  readonly headers?: (list: [string, string][]) => [string, string][];
  /** Changes the bytes of the body after everything was signed. */
  readonly tamper?: (body: Buffer) => Buffer;
}

describe("hostile webhook requests", () => {
  let home: TestHome;
  let server: Awaited<ReturnType<typeof openWebhooks>>;
  let secret: string;

  beforeEach(async () => {
    home = await openHome();
    secret = secretFor();
    await home.owner.call("trust.secret_set", { name: "webhook.calendar", value: secret });
    await turn(home.owner, "webhooks", true);
    server = await openWebhooks(home, { maxBytes: MOST, timeLimitMs: 400 });
  });
  afterEach(async () => {
    await server.close();
    await home.close();
  });

  const send = (attack: Attack): Promise<RawReply> => {
    const { id = "evt-1", at = nowSeconds(), headers = (list) => list, tamper } = attack;
    const body = Buffer.from(attack.body ?? '{"amount":10}');
    const list: [string, string][] = [
      ["host", "hooks.example.com"],
      ["content-type", "application/json"],
      ["content-length", String(body.length)],
      ["webhook-id", id],
      ["webhook-timestamp", String(at)],
      ["webhook-signature", sign(attack.secret ?? secret, id, String(at), body)],
      ["connection", "close"],
    ];
    const line = attack.line ?? "POST /hooks/calendar";
    return raw(server.port, requestBytes(line, headers(list), tamper ? tamper(body) : body));
  };
  const said = ({ status, body }: RawReply): string =>
    `${status} ${/"code":"(\w+)"/.exec(body)?.[1] ?? body}`;
  const without = (name: string) => (list: [string, string][]) =>
    list.filter(([own]) => own !== name);
  const set = (name: string, value: string) => (list: [string, string][]) =>
    list.map(([own, old]): [string, string] => [own, own === name ? value : old]);
  const twice = (name: string, value?: string) => (list: [string, string][]) =>
    list.flatMap(([own, old]): [string, string][] =>
      own === name
        ? [
            [own, old],
            [own.toUpperCase(), value ?? old],
          ]
        : [[own, old]],
    );
  /** Every attack gets its answer, nothing is written, and an honest message still goes through. */
  const all = async (attacks: Readonly<Record<string, readonly [Attack, string]>>) => {
    const got: Record<string, string> = {};
    for (const [name, [attack]] of Object.entries(attacks)) got[name] = said(await send(attack));
    expect(got).toEqual(
      Object.fromEntries(Object.entries(attacks).map(([name, [, answer]]) => [name, answer])),
    );
    expect(outboxRows(home.home)).toEqual([]);
    expect(said(await send({ id: "honest" }))).toBe('200 {"accepted":true}');
    expect(server.troubles).toEqual([]);
  };

  it("what is not signed exactly so is refused", async () => {
    const forged = "401 ERR_WEBHOOK_SIGNATURE";
    const now = nowSeconds();
    await all({
      "one byte of the body": [
        { tamper: (body) => Buffer.from(body.toString().replace("10", "11")) },
        forged,
      ],
      "one space more": [
        {
          tamper: (body) => Buffer.from(body.toString().replace(":", ": ")),
          headers: set("content-length", "14"),
        },
        forged,
      ],
      "another key": [{ secret: secretFor() }, forged],
      "another ID": [{ headers: set("webhook-id", "evt-2") }, forged],
      "another time": [{ at: now, headers: set("webhook-timestamp", String(now + 1)) }, forged],
      "an empty signature": [{ headers: set("webhook-signature", "v1,") }, forged],
      "another version": [{ headers: set("webhook-signature", "v1a,AAAA") }, forged],
      "an old time, signed": [{ at: now - 302 }, "401 ERR_WEBHOOK_TIME"],
      "a time to come, signed": [{ at: now + 310 }, "401 ERR_WEBHOOK_TIME"],
    });
  });

  it("a header that is missing, comes twice or is no name is refused before anything is read", async () => {
    await all({
      "no ID": [{ headers: without("webhook-id") }, "400 ERR_WEBHOOK_HEADERS"],
      "no time": [{ headers: without("webhook-timestamp") }, "400 ERR_WEBHOOK_HEADERS"],
      "no signature": [{ headers: without("webhook-signature") }, "400 ERR_WEBHOOK_HEADERS"],
      "two IDs": [{ headers: twice("webhook-id", "evt-2") }, "400 ERR_HEADER_TWICE"],
      "two times": [{ headers: twice("webhook-timestamp") }, "400 ERR_HEADER_TWICE"],
      "two signatures": [{ headers: twice("webhook-signature") }, "400 ERR_HEADER_TWICE"],
      "two types": [{ headers: twice("content-type", "text/html") }, "400 ERR_HEADER_TWICE"],
      "a time that is no number": [
        { headers: set("webhook-timestamp", "1e9") },
        "400 ERR_WEBHOOK_HEADERS",
      ],
      "a very long list of signatures": [
        { headers: set("webhook-signature", "v1,AAAA ".repeat(700)) },
        "400 ERR_WEBHOOK_HEADERS",
      ],
      "an ID with a space": [{ id: "a b" }, "400 ERR_WEBHOOK_ID"],
      "an ID with a dot, which would move the border to the time": [
        { id: "evt.1" },
        "400 ERR_WEBHOOK_ID",
      ],
      "an ID with a letter that is no ASCII": [{ id: "évt" }, "400 ERR_WEBHOOK_ID"],
      "an ID that is too long": [{ id: "a".repeat(201) }, "400 ERR_WEBHOOK_ID"],
      "another type": [{ headers: set("content-type", "text/plain") }, "415 ERR_CONTENT_TYPE"],
      "a type with another alphabet": [
        { headers: set("content-type", "application/json; charset=utf-16") },
        "415 ERR_CONTENT_TYPE",
      ],
      "a packed body": [
        { headers: (list) => [["content-encoding", "gzip"], ...list] },
        "415 ERR_CONTENT_TYPE",
      ],
    });
  });

  it("only the exact route of a hook is one", async () => {
    const none = "404 ERR_NOT_FOUND";
    await all({
      "another hook": [{ line: "POST /hooks/other" }, none],
      "the hooks": [{ line: "POST /hooks/" }, none],
      "a way back": [{ line: "POST /hooks/build/../calendar" }, none],
      "a query": [{ line: "POST /hooks/calendar?hook=build" }, none],
      "a letter in another way": [{ line: "POST /hooks/c%61lendar" }, none],
      "a whole address": [{ line: "POST http://hooks.example.com/hooks/calendar" }, none],
      "a name every object has": [{ line: "POST /hooks/constructor" }, none],
      "another method": [{ line: "PUT /hooks/calendar" }, "405 ERR_METHOD"],
    });
  });

  it("a body that is too large is refused by what it declares, and by what it is", async () => {
    const large = Buffer.from(JSON.stringify({ text: "x".repeat(MOST) }));
    const chunked = (list: [string, string][]): [string, string][] => [
      ...without("content-length")(list),
      ["transfer-encoding", "chunked"],
    ];
    const inChunks = (body: Buffer): Buffer =>
      Buffer.concat([
        Buffer.from(`${body.length.toString(16)}\r\n`),
        body,
        Buffer.from("\r\n0\r\n\r\n"),
      ]);
    await all({
      "declared, and nothing of it sent": [
        { headers: set("content-length", "9999999"), tamper: () => Buffer.alloc(0) },
        "413 ERR_TOO_LARGE",
      ],
      "sent whole": [{ body: large }, "413 ERR_TOO_LARGE"],
      "sent without a length": [
        { body: large, headers: chunked, tamper: inChunks },
        "413 ERR_TOO_LARGE",
      ],
    });
    const small = await send({ id: "in-chunks", headers: chunked, tamper: inChunks });
    expect(small.status).toBe(200);
  });

  it("a signed body that is no JSON object, no UTF-8 or too deep is refused, and the kernel goes on", async () => {
    const wrong = "400 ERR_BODY";
    const deep = (levels: number) => `{"a":${"[".repeat(levels)}${"]".repeat(levels)}}`;
    await all({
      "no JSON": [{ body: "{'single': 1}" }, wrong],
      "a member twice": [{ body: '{"a":1,"a":2}' }, wrong],
      "a list": [{ body: "[]" }, wrong],
      nothing: [{ body: "" }, wrong],
      "a letter in half": [
        { body: Buffer.from([0x7b, 0x22, 0xce, 0x22, 0x3a, 0x31, 0x7d]) },
        wrong,
      ],
      "a mark before the text": [{ body: "\ufeff{}" }, wrong],
      "half of a pair": [{ body: '{"a":"\\ud800"}' }, wrong],
      "a number that no double holds": [{ body: '{"a":1e999}' }, wrong],
      ...Object.fromEntries(
        [33, 58, 61, 62, 64, 66, 2_000].map((levels) => [
          `${levels} levels`,
          [{ body: deep(levels) }, wrong] as const,
        ]),
      ),
    });
    expect((await send({ id: "deep-enough", body: deep(31) })).status).toBe(200);
  });

  it("a body that stops in the middle is ended with 408, and one whose sender goes away hurts nobody", async () => {
    const stopped = await send({ tamper: (body) => body.subarray(0, 4) });
    expect(stopped.status).toBe(408);
    await all({});
  });

  it("the same message ten times at once is written once", async () => {
    const replies = await Promise.all(Array.from({ length: 10 }, () => send({ body: '{"n":4}' })));
    expect(replies.map(said).sort()).toEqual([
      '200 {"accepted":true}',
      ...Array.from({ length: 9 }, () => '200 {"duplicate":true}'),
    ]);
    expect(outboxRows(home.home)).toHaveLength(1);
  });

  it("text in a refusal is ours: nothing of the request comes back", async () => {
    const mark = "x-mark-1234";
    const replies = [
      await send({ line: `POST /hooks/${mark}` }),
      await send({ id: `${mark} b` }),
      await send({ body: `{'${mark}'}` }),
    ];
    for (const { head, body } of replies) expect(head + body).not.toContain(mark);
  });
});
