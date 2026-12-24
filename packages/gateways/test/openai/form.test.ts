/** What the local API takes and what it refuses, over real sockets, with the real kernel behind it (plan H9, C). */
import { join } from "node:path";
import { KernelClient, Token } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { dropToken, listTokens, makeToken } from "../../src/openai/tokens.ts";
import { ApiLab, ask } from "../support/api.ts";
import { type RawReply, raw, requestBytes } from "../support/raw.ts";
import { turn } from "../support/webhook.ts";

const MOST = 64 * 1024;
let lab: ApiLab;
beforeAll(async () => {
  lab = await ApiLab.open([says(text("Γεια."))], { options: { maxBytes: MOST, timeLimitMs: 400 } });
});
afterAll(async () => {
  await lab.close();
  await closeReplays();
});

interface Attack {
  readonly line?: string;
  readonly headers?: (list: [string, string][]) => [string, string][];
  readonly body?: Buffer | string;
  /** Other bytes than those whose length was declared. */
  readonly sent?: Buffer;
  readonly address?: string;
}

const send = ({ line, headers = (list) => list, body, sent, address }: Attack) => {
  const bytes = Buffer.from(body ?? JSON.stringify(ask("Γεια")));
  const list: [string, string][] = [
    ["host", `127.0.0.1:${lab.port}`],
    ["authorization", `Bearer ${lab.token}`],
    ["content-type", "application/json"],
    ["content-length", String(bytes.length)],
    ["connection", "close"],
  ];
  const request = requestBytes(line ?? "POST /v1/chat/completions", headers(list), sent ?? bytes);
  return raw(lab.port, request, address);
};
const set =
  (name: string, value: string) =>
  (list: [string, string][]): [string, string][] =>
    list.map(([own, old]) => [own, own === name ? value : old]);
const without =
  (name: string) =>
  (list: [string, string][]): [string, string][] =>
    list.filter(([own]) => own !== name);
const plus =
  (name: string, value: string) =>
  (list: [string, string][]): [string, string][] => [...list, [name, value]];
const said = ({ status, body }: RawReply): string => {
  const { error } = JSON.parse(body) as { error: Record<string, unknown> };
  expect(Object.keys(error)).toEqual(["message", "type", "param", "code"]);
  return [status, error.code, ...(error.param === null ? [] : [error.param])].join(" ");
};
/** Every attack gets its answer, no run begins, and the next request is served. */
const all = async (attacks: Readonly<Record<string, readonly [Attack, string]>>) => {
  const got: Record<string, string> = {};
  for (const [name, [attack]] of Object.entries(attacks)) {
    const reply = await send(attack);
    got[name] = said(reply);
    expect(reply.head).not.toContain("access-control");
    expect(reply.head + reply.body).not.toContain(lab.token);
  }
  expect(got).toEqual(
    Object.fromEntries(Object.entries(attacks).map(([name, [, answer]]) => [name, answer])),
  );
  expect(await lab.runs()).toEqual([]);
  expect((await lab.request("/v1/models")).status).toBe(200);
  expect(lab.troubles).toEqual([]);
};

describe("who may ask", () => {
  it("only a program on this computer: another name, a tunnel and a page are refused before the token is looked at", async () => {
    const host = "421 wrong_host";
    const no = "403 forbidden";
    const other = (name: string): [Attack, string] => [{ headers: set("host", name) }, host];
    await all({
      "a name that leads here": other(`evil.example.com:${lab.port}`),
      "a name with our number in it": other(`127.0.0.1.nip.example.com:${lab.port}`),
      localhost: other(`localhost:${lab.port}`),
      "no port": other("127.0.0.1"),
      "another port": other("127.0.0.1:1"),
      "two hosts": [{ headers: plus("Host", "evil.example.com") }, "400 invalid_header"],
      "a page of another site": [{ headers: plus("Origin", "https://evil.example.com") }, no],
      "a page of our own address": [
        { headers: plus("Origin", `http://127.0.0.1:${lab.port}`) },
        no,
      ],
      "a page without a name": [{ headers: plus("Origin", "null") }, no],
      "a page that loads us": [{ headers: plus("Sec-Fetch-Site", "same-origin") }, no],
      "a question of a browser before the request": [
        { line: "OPTIONS /v1/models", headers: plus("Origin", "https://evil.example.com") },
        no,
      ],
      "a tunnel": [{ headers: plus("X-Forwarded-For", "203.0.113.7") }, no],
      "another tunnel": [{ headers: plus("CF-Connecting-IP", "203.0.113.7") }, no],
    });
    const { body } = await send({ headers: set("host", `localhost:${lab.port}`) });
    // Whoever has typed another name for this computer reads which one is right.
    expect(body).toContain(`http://127.0.0.1:${lab.port}/v1`);
    const headers = set("host", `[::1]:${lab.port}`);
    const six = await send({ line: "GET /v1/models", headers, address: "::1", body: "" });
    expect(six.status).toBe(200);
  });

  it("only with a token in its header, on every address, before anything of the body is read", async () => {
    const no = "401 invalid_api_key";
    const auth = (value: string): Attack => ({ headers: set("authorization", value) });
    await all({
      "no token": [{ headers: without("authorization") }, no],
      "no token for the models": [
        { line: "GET /v1/models", headers: without("authorization") },
        no,
      ],
      "another token": [auth(`Bearer ${"a".repeat(lab.token.length)}`), no],
      "a token that is cut": [auth(`Bearer ${lab.token.slice(0, -1)}`), no],
      "another kind": [auth(`Basic ${lab.token}`), no],
      "two words": [auth(`Bearer ${lab.token} x`), no],
      "a token without end": [auth(`Bearer ${"a".repeat(8_000)}`), no],
      "two tokens": [
        { headers: plus("Authorization", `Bearer ${lab.token}`) },
        "400 invalid_header",
      ],
      "a large body without a token": [
        {
          headers: (list) => set("content-length", "9999999")(without("authorization")(list)),
          sent: Buffer.alloc(0),
        },
        no,
      ],
      "a token in the address": [
        { line: `GET /v1/models?api_key=${lab.token}`, headers: without("authorization") },
        "400 query_not_allowed",
      ],
      "a token as an address": [{ line: `GET /v1/${lab.token}` }, "404 unknown_url"],
    });
  });

  it("a token is one device of the kernel: it is told once, taken back at once, and can answer nothing", async () => {
    const { owner, system, home } = lab.shop.at;
    const made = await makeToken(owner, "Επεξεργαστής 2");
    await expect(makeToken(owner, "Επεξεργαστής 2")).rejects.toThrow(/ERR_TOKEN_NAME/);
    // The system alone cannot let a program in.
    await expect(makeToken(system, "other")).rejects.toMatchObject({
      code: "ERR_DENIED",
    });
    const status = async (token: string) =>
      (
        await send({
          line: "GET /v1/models",
          headers: set("authorization", `Bearer ${token}`),
          body: "",
        })
      ).status;
    expect(await status(made.token)).toBe(200);
    const names = (await listTokens(system)).map(({ name }) => name);
    expect(names.sort()).toEqual(["Επεξεργαστής 2", "δοκιμή"]);
    expect(JSON.stringify(await listTokens(system))).not.toContain(made.token);
    // With the token somebody could also go to the kernel itself. No question is for this program there.
    const socket = await KernelClient.connectWith({
      socketPath: join(home, "run", "kernel.sock"),
      token: new Token(made.token),
    });
    for (const [method, params] of [
      ["trust.approval_list", {}],
      ["run.list", {}],
      ["trust.device_list", {}],
    ] as const)
      await expect(socket.call(method, params)).rejects.toMatchObject({ code: "ERR_DENIED" });
    socket.close();
    await dropToken(owner, "Επεξεργαστής 2");
    expect([await status(made.token), await status(lab.token)]).toEqual([401, 200]);
  });

  it("the token of a phone opens nothing here, whatever the phone calls itself, with or without the mark of the owner", async () => {
    const { owner, system } = lab.shop.at;
    for (const acts_for_owner of [false, true]) {
      const { invitation } = await owner.call("trust.device_pair", { acts_for_owner });
      const code = invitation?.code ?? "";
      // The holder of the invitation chooses the name, over whatever connection it comes in.
      for (const client of [system, owner])
        await expect(
          client.call("trust.device_pair", { invitation: code, name: " api:κινητό" }),
        ).rejects.toMatchObject({ code: "ERR_INVALID_INPUT" });
      const phone = { invitation: code, name: "κινητό api:" };
      const { device_token } = await system.call("trust.device_pair", phone);
      const headers = set("authorization", `Bearer ${device_token}`);
      expect(said(await send({ headers }))).toBe("401 invalid_api_key");
    }
  });

  it("nobody while the owner has it off, and that counts for the next request", async () => {
    const { owner } = lab.shop.at;
    await turn(owner, "api", false);
    expect(said(await send({}))).toBe("403 api_off");
    await expect(lab.start()).rejects.toThrow(/ERR_API_OFF/);
    await turn(owner, "api", true);
    expect((await lab.request("/v1/models")).status).toBe(200);
  });
});

describe("what may be asked", () => {
  it("the address, the method, the type and the size are looked at before the body", async () => {
    const chunks = `10000\r\n${"x".repeat(0x10000)}\r\n10000\r\n${"x".repeat(0x10000)}\r\n0\r\n\r\n`;
    await all({
      "another address": [{ line: "GET /v1/files" }, "404 unknown_url"],
      "two strokes": [{ line: "GET //v1/models" }, "404 unknown_url"],
      "a way back": [{ line: "GET /v1/x/../models" }, "404 unknown_url"],
      "a whole address": [{ line: "GET http://evil.example.com/v1/models" }, "404 unknown_url"],
      "another method": [{ line: "DELETE /v1/models" }, "405 method_not_allowed"],
      "a chat without a body": [{ line: "GET /v1/chat/completions" }, "405 method_not_allowed"],
      "another type": [
        { headers: set("content-type", "text/plain") },
        "415 unsupported_media_type",
      ],
      "a form of a page": [
        { headers: set("content-type", "application/x-www-form-urlencoded") },
        "415 unsupported_media_type",
      ],
      "a packed body": [{ headers: plus("content-encoding", "br") }, "415 unsupported_media_type"],
      "too large by its own word": [
        { headers: set("content-length", String(MOST + 1)), sent: Buffer.alloc(0) },
        "413 request_too_large",
      ],
      "too large without a word": [
        {
          headers: (list) => plus("transfer-encoding", "chunked")(without("content-length")(list)),
          sent: Buffer.from(chunks),
        },
        "413 request_too_large",
      ],
    });
    // A body that stops in the middle has its time, and no more.
    expect((await send({ sent: Buffer.from('{"model"') })).status).toBe(408);
  });

  it("a body that is no JSON object in UTF-8 is refused, and none of it comes back", async () => {
    const wrong = "400 invalid_json";
    const deep = `{"model":"auto","messages":${"[".repeat(62)}${"]".repeat(62)}}`;
    await all({
      "no JSON": [{ body: "{'secret-mark': 1}" }, wrong],
      "a list": [{ body: "[]" }, wrong],
      nothing: [{ body: "" }, wrong],
      "a member twice": [{ body: '{"model":"a","model":"b"}' }, wrong],
      "a letter in half": [
        {
          body: Buffer.concat([Buffer.from('{"model":"'), Buffer.from([0xce]), Buffer.from('"}')]),
        },
        wrong,
      ],
      "too deep": [{ body: deep }, wrong],
    });
    expect((await send({ body: "{'secret-mark': 1}" })).body).not.toContain("secret-mark");
  });

  it("each field that is wrong is named", async () => {
    const chat = (more: object): Attack => ({ body: JSON.stringify(ask("Γεια", more)) });
    const messages = (...list: unknown[]): Attack => chat({ messages: list });
    const user = { role: "user", content: "Γεια" };
    const own = { name: "read", description: "Reads", parameters: { type: "object" } };
    const field = (more: object, param: string): [Attack, string] => [
      chat(more),
      `400 invalid_value ${param}`,
    ];
    const message = (one: unknown, param: string): [Attack, string] => [
      messages(user, one),
      `400 invalid_value messages[1]${param}`,
    ];
    await all({
      "a field that nobody knows": [chat({ sudo: true }), "400 unknown_parameter sudo"],
      "a field that every object has": [
        { body: '{"constructor":1}' },
        "400 unknown_parameter constructor",
      ],
      "a field with signs": [chat({ "a\u001b[31m b": 1 }), "400 unknown_parameter a??31m?b"],
      "no model": field({ model: undefined }, "model"),
      "a model that is a number": field({ model: 5 }, "model"),
      "no messages": field({ messages: undefined }, "messages"),
      "an empty list": field({ messages: [] }, "messages"),
      "too many": field({ messages: Array.from({ length: 2_001 }, () => "") }, "messages"),
      "nobody asks": field({ messages: [{ role: "system", content: "x" }] }, "messages"),
      "an empty wish": field(
        { messages: [{ role: "user", content: " \n" }] },
        "messages[0].content",
      ),
      "a text in place of a message": message("Γεια", ""),
      "another role": message({ role: "robot", content: "x" }, ".role"),
      "an answer of a tool": message({ role: "tool", tool_call_id: "1", content: "x" }, ".role"),
      "a call of a tool": message(
        { role: "assistant", content: null, tool_calls: [{ id: "1" }] },
        ".tool_calls",
      ),
      "something beside": message({ ...user, cache_control: {} }, ".cache_control"),
      "no content": message({ role: "user" }, ".content"),
      "a picture": message(
        { role: "user", content: [{ type: "image_url", image_url: { url: "x" } }] },
        ".content[0].type",
      ),
      "a part without text": message(
        { role: "user", content: [{ type: "text" }] },
        ".content[0].text",
      ),
      "a stream that is a word": field({ stream: "yes" }, "stream"),
      "options without a stream": field({ stream_options: {} }, "stream_options"),
      "another option": field(
        { stream: true, stream_options: { include_all: true } },
        "stream_options.include_all",
      ),
      "two answers": field({ n: 2 }, "n"),
      "a word that stops": field({ stop: "Τέλος" }, "stop"),
      "a form of the answer": field(
        { response_format: { type: "json_object" } },
        "response_format",
      ),
      "a very warm model": field({ temperature: 3 }, "temperature"),
      "no tokens": field({ max_tokens: 0 }, "max_tokens"),
      "a tool that must be used": field({ tool_choice: "required" }, "tool_choice"),
      "a function of the caller with the name of one of ours": field(
        { tools: [{ type: "function", function: own }] },
        "tools[0].function.description",
      ),
      "a tool that is not here": field(
        { tools: [{ type: "function", function: { name: "launch" } }] },
        "tools",
      ),
      "another kind of tool": field({ tools: [{ type: "custom" }] }, "tools[0].type"),
    });
  });

  it("a conversation with more text than a goal may have is refused, in letters and not in bytes", async () => {
    await lab.stop();
    await lab.start({ options: { timeLimitMs: 5_000 } });
    const long = (letters: number) => lab.chat(ask("ώ".repeat(letters)));
    const { status, json } = await long(100_001);
    expect([status, json.error.param]).toEqual([400, "messages"]);
    expect((await long(100_000)).status).toBe(200);
  });
});
