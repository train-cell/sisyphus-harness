/**
 * The table of the network (plan §16.3): every file of the product that opens a connection or waits for one is named by a row, and every
 * row names a file that does so. A new caller that no row names fails here, so the privacy page cannot leave it out.
 */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { type FeatureFlag, RADAR } from "../../src/work/flags.ts";
import { NETWORK_ROWS, networkNow } from "../../src/work/network.ts";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

/**
 * What opens a connection or waits for one, in the languages of the product. The import of a library of the network counts already: how a
 * name of it is called later can have any form. An import of types only connects to nothing.
 */
const CALLS: readonly RegExp[] = [
  // TypeScript
  /\bfetch\(/,
  /(?:\bglobalThis|\bwindow|\bself)(?:\.fetch\b|\["fetch"\])/,
  /\?\? fetch\b/,
  /new (?:WebSocket|WebSocketServer|EventSource|XMLHttpRequest|RTCPeerConnection)\(/,
  /\bsendBeacon\(/,
  /^import (?!type\b)[^;]*?\bfrom "(?:node:)?(?:net|http|https|http2|tls|dgram|dns|dns\/promises)";/m,
  /^import (?!type\b)[^;]*?\bfrom "(?:ws|undici|axios|got|node-fetch|ky)(?:\/[^"]*)?";/m,
  /\b(?:StreamableHTTPClientTransport|SSEClientTransport)\b/,
  // Rust
  /\b(?:reqwest|ureq|hyper|tungstenite|quinn|rustls)::/,
  /\b(?:TcpStream|TcpListener|UdpSocket)\b/,
  // Python
  /^\s*(?:import|from) (?:socket|ssl|http\.client|http\.server|urllib\.request|requests|httpx|aiohttp|websockets?|ftplib|smtplib|socketserver)\b/m,
  /\burllib\.request\b/,
  /\b(?:asyncio\.)?(?:open_connection|start_server|create_connection)\(/,
];
const ROOTS = [
  ...["packages", "crates", "python", "packaging"],
  ...["apps/web/src", "apps/desktop", "vendor/pi-agent"],
];
const SKIPPED = new Set(["node_modules", "test", "tests", "examples", "target", "dist", ".cache"]);

function sourceFiles(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    if (SKIPPED.has(name)) return [];
    const path = join(folder, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(?:[cm]?[jt]sx?|rs|py|html)$/.test(name) ? [path] : [];
  });
}

const KERNEL =
  "it speaks with the kernel through a file on this computer (a Unix socket), and no address is in it";
const FOLDER_ONLY =
  "git takes a release out of a folder on this computer, and it may go no other way (`GIT_ALLOW_PROTOCOL`)";
/**
 * Files that have one of the words above and reach no address. Each one says why, so that a real caller cannot hide here unnoticed: a file
 * that stops having the word has to go from the list.
 */
const NO_ADDRESS: Readonly<Record<string, string>> = {
  "apps/desktop/measure.py":
    "it measures the app for whoever builds it, and asks the kernel through a file on this computer (a Unix socket)",
  "apps/desktop/src-tauri/src/check.rs":
    "the look of the app at itself (`--check`): it opens doors on this computer, and sees that its page comes to none of them",
  "crates/harness-trust/src/rules/review.rs":
    "a list of the names of programs and of calls that a review looks for in a command",
  "crates/harness-trust/src/windows/native/tests.rs":
    "tests for Windows: they open a door on this computer, and a command in the sandbox may not reach it",
  "packages/protocol/src/client/wire.ts": KERNEL,
  "python/harness_eval/arena/bare_table.py":
    "it makes a socket without a name, to see whether the system still tells what a program has open",
  "python/harness_eval/core/person.py":
    "it asks this computer for its own name, to take that name out of what a test has said",
  "python/harness_evolve/overlay/source.py": FOLDER_ONLY,
  "python/harness_evolve/overlay/update.py": FOLDER_ONLY,
  "python/harness_evolve/radar/company.py":
    "it reads the file with the proxy and the certificates of a company, and the transport beside it is the one that connects",
  "python/harness_protocol/client/client.py": KERNEL,
  "python/harness_protocol/client/inbox.py": KERNEL,
  "packages/testkit/src/egress/patches.ts":
    "it takes the network away from a test, and asks nobody",
  "packages/testkit/src/egress/hosts.ts": "it reads an address and does not use it",
  "packages/runtime/src/providers/this-computer.ts":
    "it judges an address by its spelling, and asks nobody for a name",
  "packages/browser/src/policy.ts": "it judges an address, and the door is the one that connects",
  "packages/testkit/src/replay/server.ts":
    "the played model of a test and of the demo: it waits on this computer, and nothing of the product starts it",
};

const nameOf = (path: string, root: string): string => relative(root, path).split(sep).join("/");

/** The files below these folders that open a connection or wait for one, as their paths from the root. */
const callersIn = (root: string, folders: readonly string[]): string[] =>
  folders
    .flatMap((folder) => sourceFiles(join(root, folder)))
    .filter((path) => CALLS.some((one) => one.test(readFileSync(path, "utf8"))))
    .map((path) => nameOf(path, root))
    .sort();

describe("the table of the network", () => {
  const callers = callersIn(ROOT, ROOTS);
  const named = new Set(NETWORK_ROWS.flatMap(({ files }) => files));

  it("names every file that opens a connection or waits for one", () => {
    expect(callers.filter((path) => !named.has(path) && !(path in NO_ADDRESS))).toEqual([]);
  });

  it("names only files that do so, and the three that begin something of somebody else", () => {
    const others = [...named].filter((path) => !callers.includes(path)).sort();
    // The first one starts git for an address of a plugin, the second one loads the library that the person has installed for WhatsApp, and the
    // third one starts a tool server that is a program.
    const [git, library, program] = [
      "packages/cli/src/plugins/fetch.ts",
      "packages/gateways/src/whatsapp/loader.ts",
      "packages/mcp/src/program.ts",
    ];
    expect(others).toEqual([git, library, program]);
    expect(readFileSync(join(ROOT, git), "utf8")).toMatch(/\b(?:spawn|execFile)\(/);
    expect(readFileSync(join(ROOT, library), "utf8")).toMatch(/\bawait import\(pathToFileURL\(/);
    expect(readFileSync(join(ROOT, program), "utf8")).toMatch(/\bspawn\(/);
  });

  it("reads every folder that has code of the product", () => {
    // What is here instead is for whoever builds the program, or an example to copy.
    const others = [
      "defaults",
      "docs",
      "evals",
      "policy",
      "reuse",
      "schemas",
      "scripts",
      "templates",
    ];
    // Tools write these, and they are in no commit.
    const written = /^(?:\.|__|node_modules$)/;
    const inside = (folder: string) =>
      readdirSync(join(ROOT, folder), { withFileTypes: true })
        .filter((one) => one.isDirectory() && !written.test(one.name))
        .map(({ name }) => join(folder, name));
    const isRead = (folder: string) => ROOTS.some((root) => `${root}/`.startsWith(`${folder}/`));
    expect(
      inside("")
        .filter((folder) => !isRead(folder))
        .sort(),
    ).toEqual(others);
    for (const folder of ["apps", "vendor"])
      expect(inside(folder).filter((part) => !isRead(part))).toEqual([]);
  });

  it("has no file on the list of those without an address that is not a caller at all, or that a row names", () => {
    for (const path of Object.keys(NO_ADDRESS)) {
      expect([path, callers.includes(path)]).toEqual([path, true]);
      expect([path, named.has(path)]).toEqual([path, false]);
    }
  });

  it.each([
    ["a.ts", 'const answer = await fetch("https://example.com");'],
    ["b.ts", "const send = options.fetch ?? globalThis.fetch;"],
    ["c.ts", 'import net from "node:net";\nnet.connect({ host, port });'],
    ["d.ts", 'import {\n  request,\n  type Agent,\n} from "node:https";'],
    ["e.tsx", "new EventSource(address);"],
    ["f.mjs", 'import { fetch as ask } from "undici";'],
    ["g.rs", "let body = reqwest::get(address).await?;"],
    ["h.rs", "use std::net::UdpSocket;"],
    ["i.py", "from urllib.request import urlopen"],
    ["j.py", "import urllib.request\nurllib.request.urlopen(address)"],
    ["k.py", "import http.client\nhttp.client.HTTPSConnection(host)"],
    ["l.py", "import socket\nsocket.create_connection((host, 443))"],
    ["m.py", "    import httpx"],
  ])("finds a new caller: %s", (name, text) => {
    const root = mkdtempSync(join(tmpdir(), "network-callers-"));
    try {
      mkdirSync(join(root, "packages/new/src"), { recursive: true });
      writeFileSync(join(root, "packages/new/src", name), `${text}\n`);
      expect(callersIn(root, ["packages"])).toEqual([`packages/new/src/${name}`]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    'import type { IncomingMessage } from "node:http";',
    "// It asks for a prefetch (nobody connects).",
    "from urllib.parse import urlsplit",
    "let fetch = i64::try_from(limit + 1);",
    'requests.setdefault("x", [])',
  ])("does not take a word for a call: %s", (text) => {
    expect(CALLS.filter((one) => one.test(text))).toEqual([]);
  });

  it("has a key for each row, and each key is used once", () => {
    const keys = NETWORK_ROWS.map(({ id }) => id);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key).toMatch(/^[a-z][a-z0-9_]*$/);
  });

  it("has nothing that is on in a new profile", () => {
    expect(NETWORK_ROWS.map((row) => row.default)).not.toContain("on");
    for (const row of NETWORK_ROWS.filter(({ reach }) => reach !== "this_computer"))
      expect([row.id, ["off", "by_setting", "by_command"].includes(row.default)]).toEqual([
        row.id,
        true,
      ]);
  });
});

describe("what is on now", () => {
  const homes: string[] = [];
  afterAll(() => {
    for (const home of homes) rmSync(home, { recursive: true, force: true });
  });
  const home = (models?: object): string => {
    const folder = mkdtempSync(join(tmpdir(), "network-"));
    homes.push(folder);
    if (models !== undefined) {
      mkdirSync(join(folder, "config"), { recursive: true });
      writeFileSync(join(folder, "config", "models.json"), JSON.stringify(models));
    }
    return folder;
  };
  const flag = (flag_id: string, value: boolean): FeatureFlag =>
    ({
      flag_id,
      model_id: "*",
      value: { kind: "switch", value },
      default_value: { kind: "switch", value: false },
      proven_benefit: false,
    }) as FeatureFlag;
  const provider = (base_url: string) => ({
    default: null,
    providers: [{ id: "one", dialect: "openai", base_url, models: [] }],
  });
  /** Each row by its key: whether it is on, and where it connects. */
  const stands = async (...given: Parameters<typeof networkNow>) =>
    Object.fromEntries(
      (await networkNow(...given)).map(({ id, on_now, reach }) => [id, [on_now, reach]]),
    );
  const onIn = async (...given: Parameters<typeof networkNow>) =>
    (await networkNow(...given)).filter(({ on_now }) => on_now === true).map(({ id }) => id);

  it("a fresh home has only the page itself, and nothing goes out of this computer", async () => {
    expect(await onIn(home(), [], [])).toEqual(["studio_page"]);
  });

  it("what waits for a person or for a test has no now", async () => {
    const now = await stands(home(), [], []);
    expect([now.local_model_probe?.[0], now.test_tools?.[0]]).toEqual([null, null]);
  });

  it("a provider outside is one, and a provider on this computer says that it is here", async () => {
    const outside = await stands(home(provider("https://api.example.com/v1")), [], []);
    expect(outside.model_provider).toEqual([true, "provider"]);
    expect(outside.model_facts?.[0]).toBe(false);
    const inside = await stands(home(provider("http://127.0.0.1:8080/v1")), [], []);
    expect(inside.model_provider).toEqual([true, "this_computer"]);
    expect(inside.model_facts?.[0]).toBe(true);
  });

  it("a tool server at an address and one that is a program have a row each, and one that does not count has none", async () => {
    const http = { kind: "http", runs: "https://tools.example.com/mcp", is_hidden: false } as const;
    const program = { kind: "stdio", runs: "node server.js", is_hidden: false } as const;
    const both = await stands(home(), [], [http, program]);
    expect(both.tool_servers).toEqual([true, "tool_server"]);
    expect(both.tool_programs).toEqual([true, "anywhere"]);
    const here = { ...http, runs: "http://localhost:9/mcp" };
    expect((await stands(home(), [], [here])).tool_servers).toEqual([true, "this_computer"]);
    expect(await onIn(home(), [], [{ ...http, is_hidden: true }])).toEqual(["studio_page"]);
  });

  it.each([
    [RADAR, "radar_feeds"],
    ["gateway.whatsapp", "whatsapp"],
    ["gateway.api", "local_api"],
    ["gateway.webhooks", "webhooks"],
    ["browser.enabled", "browser"],
    ["tools.web", "web_pages"],
    ["backend.ssh", "other_computers"],
  ])("the switch %s turns its row on", async (switched, id) => {
    expect((await stands(home(), [flag(switched, true)], []))[id]?.[0]).toBe(true);
    expect((await stands(home(), [flag(switched, false)], []))[id]?.[0]).toBe(false);
  });

  it("a speech server of the voice file is on, and a program for the speech is not one", async () => {
    const withVoice = (hearing: unknown): string => {
      const folder = home({ default: null, providers: [] });
      writeFileSync(join(folder, "config", "voice.json"), JSON.stringify({ hearing }));
      return folder;
    };
    const server = withVoice([{ kind: "server", url: "http://127.0.0.1:9", model: "m" }]);
    expect((await stands(server, [], [])).speech_server?.[0]).toBe(true);
    const program = withVoice([{ kind: "whisper.cpp", model: "/m.bin" }]);
    expect((await stands(program, [], [])).speech_server?.[0]).toBe(false);
    expect((await stands(withVoice("no list"), [], [])).speech_server?.[0]).toBe(false);
  });

  describe("the export of traces", () => {
    const withFile = (text: string): string => {
      const folder = home({ default: null, providers: [] });
      writeFileSync(join(folder, "config", "telemetry.json"), text, { mode: 0o600 });
      return folder;
    };
    const withUrl = (url: string) => withFile(JSON.stringify({ otlp: { url } }));
    const row = async (folder: string) =>
      (await networkNow(folder, [], [])).find(({ id }) => id === "trace_export");

    it("is off without an address, and nothing else has a host", async () => {
      for (const folder of [home(), withFile("{}"), withFile('{"otlp": null}')])
        expect(await row(folder)).toMatchObject({
          ...{ setting: "config/telemetry.json", default: "by_setting", canBeOff: true },
          ...{ on_now: false, host: null, reach: "collector" },
        });
      const rows = await networkNow(withUrl("https://otel.example/v1/traces"), [], []);
      expect(rows.filter(({ host }) => host !== null).map(({ id }) => id)).toEqual([
        "trace_export",
      ]);
    });

    it.each([
      ["https://otel.example/v1/traces", "otel.example", "collector"],
      ["https://otel.example:4318/v1/traces", "otel.example:4318", "collector"],
      ["https://10.0.0.5/v1/traces", "10.0.0.5", "collector"],
      ["https://10.0.0.5.example/v1/traces", "10.0.0.5.example", "collector"],
      ["http://127.0.0.1:4318/v1/traces", "127.0.0.1:4318", "this_computer"],
      ["http://[::1]:4318/v1/traces", "[::1]:4318", "this_computer"],
      ["https://127.0.0.1:4318/v1/traces", "127.0.0.1:4318", "this_computer"],
    ])("waits for the person each time and names the host of %s", async (url, host, reach) => {
      expect(await row(withUrl(url))).toMatchObject({ on_now: null, host, reach });
    });

    it("names the host also when a key goes along, and says nothing of the key", async () => {
      const url = "https://otel.example/v1/traces";
      for (const more of [{ key: "planted-9c4e" }, { key: "planted-9c4e", header: "x-api-key" }]) {
        const found = await row(withFile(JSON.stringify({ otlp: { url, ...more } })));
        expect(found).toMatchObject({ on_now: null, host: "otel.example" });
        expect(JSON.stringify(found)).not.toMatch(/planted|x-api-key/);
      }
    });

    it.each([
      "http://otel.example/v1/traces",
      "http://localhost:4318/v1/traces",
      "http://127.0.0.2/v1/traces",
      "http://127.0.0.1.otel.example/v1/traces",
      "https://otel.example",
      "https://otel.example/",
      "https://otel.example/v1/../traces",
      "https://otel.example/v1/traces?key=planted-9c4e",
      "https://otel.example/v1/traces#planted-9c4e",
      "https://planted-9c4e@otel.example.com/v1/traces",
      `https://x:${"planted-9c4e"}@otel.example.com/v1/traces`,
      "https://Otel.example/v1/traces",
      "https://otel.example:0/v1/traces",
      "https://otel.example:65536/v1/traces",
      "https://οτελ.example/v1/traces",
      ...[
        "2130706433",
        "0x7f000001",
        "0x7f.0x1",
        "127.1",
        "0300.0250.1.5",
        "10.0.0.256",
        "10.0.0.05",
        "otel.7",
      ].map((host) => `https://${host}/v1/traces`),
      "ftp://otel.example/v1/traces",
      "otel.example/v1/traces",
      " https://otel.example/v1/traces",
      "https://otel.example/v1/traces\n",
      "",
    ])("shows no part of an address that does not count: %j", async (url) => {
      const found = await row(withUrl(url));
      expect(found).toMatchObject({ on_now: null, host: null });
      expect(JSON.stringify(found)).not.toMatch(/planted|otel|127/);
    });

    it("names no host from a file that the kernel would not take", async () => {
      const url = "https://otel.example/v1/traces";
      const good = JSON.stringify({ otlp: { url } });
      for (const text of [
        "no JSON",
        `{"otlp": {"url": "${url}", "url": "${url}"}}`,
        JSON.stringify({ otlp: { url, headers: { authorization: "planted-9c4e" } } }),
        JSON.stringify({ otlp: { url }, more: 1 }),
        JSON.stringify({ otlp: { url, key: 7 } }),
        JSON.stringify({ otlp: { url, key: "Planted 9c4e" } }),
        JSON.stringify({ otlp: { url, header: "x-api-key" } }),
        JSON.stringify({ otlp: { url, key: "stored", header: "host" } }),
        JSON.stringify({ otlp: url }),
        "[]",
        good + " ".repeat(1 << 21),
      ])
        expect((await row(withFile(text)))?.host).toBeNull();
      const open = withFile(good);
      chmodSync(join(open, "config", "telemetry.json"), 0o622);
      const linked = home({ default: null, providers: [] });
      symlinkSync(
        join(withFile(good), "config", "telemetry.json"),
        join(linked, "config", "telemetry.json"),
      );
      for (const folder of [open, linked])
        expect(await row(folder)).toMatchObject({ on_now: null, host: null });
    });
  });
});
