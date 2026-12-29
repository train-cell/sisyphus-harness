/**
 * The places of the owner through the program itself (plan H9, D71): how they are stored, and what a run sees of them. The program and the
 * kernel are the real ones. stands in: the replay server, for a real model, which would cost money, and `docker` (see its own first lines).
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { type Daemon, IMAGE, newDaemon } from "../../backends/test/support/place-world.ts";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { closeKernelWorlds } from "../../tools/test/support/kernel-world.ts";
import { keepsHome, type Setup } from "../src/work/story.ts";
import { cutOff } from "./support/cut-off.ts";
import { Workshop } from "./support/workshop.ts";
import { Opened } from "./tui/support/desk.ts";

const HOST_KEY = `ssh-ed25519 ${Buffer.concat([
  Buffer.from([0, 0, 0, 11]),
  Buffer.from("ssh-ed25519"),
  Buffer.from([0, 0, 0, 32]),
  Buffer.alloc(32, 7),
]).toString("base64")}`;

let shop: Workshop;
let daemon: Daemon;
beforeAll(async () => {
  shop = await Workshop.open();
  daemon = await newDaemon();
});
afterEach(closeReplays);
afterAll(async () => {
  await shop.close();
  await closeKernelWorlds();
});

const cli = (...words: string[]) => shop.cli(words);
const listed = async () => (await cli("places", "list", "--json")).json();
const turn = async (flag: string, value: "on" | "off") =>
  expect((await cli("flags", "set", flag, value)).exit).toBe(0);
const container = () => [
  ...["places", "add", "tests", "--image", IMAGE, "--minutes", "5"],
  ...["--program", daemon.place.program ?? "", "--socket", daemon.place.socket ?? ""],
];

describe("the owner", () => {
  it("stores a container, sees it and takes it away", async () => {
    expect((await cli("places", "list")).out).toContain("no place is stored");
    const added = await cli(...container());
    expect([added.exit, added.out, added.err]).toEqual([
      0,
      expect.stringContaining("tests is stored"),
      expect.stringContaining("flags set backend.docker on"),
    ]);
    expect(await listed()).toEqual({
      places: [
        {
          place: { ...daemon.place, memory_mb: 1024, cpus: 1, pids: 128, minutes: 5 },
          public_key: null,
        },
      ],
    });
    expect((await cli("places", "list")).out).toContain("a container that only reads the project");
    expect((await cli("places", "remove", "tests")).exit).toBe(0);
    expect(await listed()).toEqual({ places: [] });
  });

  it("reads why a tag is no image for a place, with the command that shows the digest", async () => {
    for (const image of ["alpine:latest", "alpine", "alpine@sha256:abc"]) {
      const { exit, err } = await cli("places", "add", "box", "--image", image);
      expect(exit).toBe(2);
      const said = err.replace(/\s+/g, " ");
      expect(said).toContain("--image takes an image by its digest: NAME@sha256: and 64 signs.");
      expect(said).toContain("a tag can be another program tomorrow");
      expect(said).toContain(
        `docker image inspect --format '{{index .RepoDigests 0}}' ${image.split("@")[0]}`,
      );
    }
    expect(await listed()).toEqual({ places: [] });
  });

  it("reads that a name is taken, with the command that frees it, and the place stays as it was", async () => {
    expect((await cli(...container())).exit).toBe(0);
    const before = await listed();
    const { exit, err } = await cli(...container(), "--write");
    expect(exit).toBe(2);
    expect(err).toContain("a place called tests is stored already");
    expect(err).toContain("places remove tests");
    expect(await listed()).toEqual(before);
    expect((await cli("places", "remove", "tests")).exit).toBe(0);
  });

  it("stores another computer, and gets the public half of a key that the kernel has made", async () => {
    const added = await cli(
      ...["places", "add", "build-box", "--host", "build.example.com", "--user", "builder"],
      ...["--folder", "/srv/έργο", "--host-key", `${HOST_KEY} root@build`, "--env", "LANG"],
    );
    expect([added.exit, added.out]).toEqual([
      0,
      expect.stringMatching(/^ssh-ed25519 [A-Za-z0-9+/]+={0,2}( \S+)?\n$/u),
    ]);
    const { places } = (await listed()) as { places: { place: unknown; public_key: string }[] };
    expect(places).toMatchObject([
      { place: { host_key: HOST_KEY, env: ["LANG"], port: 22 }, public_key: added.out.trim() },
    ]);
    const folder = join(shop.at.home, "secrets", "places");
    const key = readFileSync(join(folder, "build-box"), "utf8");
    const middle = key.split("\n")[2] ?? "";
    expect(middle).not.toBe("");
    for (const said of [added, await cli("places", "list"), await cli("places", "list", "--json")])
      expect(said.out + said.err).not.toContain(middle);
    expect((await cli("places", "remove", "build-box")).exit).toBe(0);
    expect(existsSync(folder) ? readdirSync(folder) : []).toEqual([]);
  });

  it.each([
    ["no kind", ["x"], "--image for a container, or --host"],
    ["two kinds", ["x", "--image", IMAGE, "--host", "h"], "--image for a container, or --host"],
    ["an option of the other kind", ["x", "--image", IMAGE, "--nearby"], "--nearby is for"],
    ["no number", ["x", "--image", IMAGE, "--memory", "πολλά"], "--memory is a number"],
    ["a missing word", ["x", "--host", "h", "--user", "u"], "needs --folder"],
    ["a key that is not there", ["x", ...remoteWords("u", "/srv/a"), "--key", "nothing"], "key"],
  ])("hears what is wrong with %s", async (_what, words, why) => {
    const said = await cli("places", "add", ...words);
    expect([said.exit, said.err]).toEqual([2, expect.stringContaining(why)]);
  });

  it.each([
    ["a tag", ["x", "--image", "python:3.12"]],
    ["root", ["x", ...remoteWords("root", "/srv/a")]],
    ["a home as a whole", ["x", ...remoteWords("u", "/home/example")]],
  ])("is refused by the kernel with %s", async (_what, words) => {
    const said = await cli("places", "add", ...words);
    expect(said.exit).not.toBe(0);
    expect(await listed()).toEqual({ places: [] });
  });

  it("gives a key without showing it, and a text that is no key is refused without a word of it", async () => {
    const file = join(shop.at.home, "..", "no-key");
    writeFileSync(file, "hunter2 is no key\n");
    const said = await cli("places", "add", "x", ...remoteWords("u", "/srv/a"), "--key", file);
    expect(said.exit).not.toBe(0);
    expect(said.out + said.err).not.toContain("hunter2");
  });
});

function remoteWords(user: string, folder: string): string[] {
  return ["--host", "h", "--user", user, "--folder", folder, "--host-key", HOST_KEY];
}

/** The first request of a run, without what is different in every run: its project and its time. */
async function beginning(): Promise<{ system: string; tools: string }> {
  const server = await shop.modelSays([says(text("Τέλος."))]);
  expect((await cli("run", "Πες κάτι")).exit).toBe(0);
  const request = server.player.requests[0]?.request;
  const system = request?.messages.filter(({ role }) => role === "system").map((one) => one.text);
  return { system: (system ?? []).join("\n"), tools: JSON.stringify(request?.tools) };
}

describe("a run", () => {
  const search = (id: string, input: unknown) => calls(call(id, "tool_search"), args(input));
  const wish = { place: "tests", command: ["/bin/sh", "-c", "cat a.txt; echo τέλος"] };
  const uses = [
    search("s1", { query: "docker container" }),
    search("s2", { load: ["container_run"] }),
    search("s3", { call: "container_run", arguments: wish }),
    says(text("Έτοιμο.")),
  ];
  const answers = (requests: readonly { request: { messages: readonly { text: string }[] } }[]) =>
    (requests.at(-1)?.request.messages ?? []).map((one) => one.text).join("\n");

  beforeAll(async () => {
    await shop.scene([says(text("."))]);
    await turn("tools.deferral", "on");
  });

  it("begins byte for byte the same with the flags off, on without a place, and on with places", async () => {
    const off = await beginning();
    expect(off.system).not.toBe("");
    await turn("backend.docker", "on");
    await turn("backend.ssh", "on");
    expect(await beginning()).toEqual(off);
    expect((await cli(...container())).exit).toBe(0);
    expect((await cli("places", "add", "x", ...remoteWords("u", "/srv/a"))).exit).toBe(0);
    expect(await beginning()).toEqual(off);
    await turn("backend.docker", "off");
    expect(await beginning()).toEqual(off);
  });

  it("finds no tool for containers while the flag is off", async () => {
    const server = await shop.modelSays(uses);
    expect((await cli("run", "Τρέξε το σε container")).exit).toBe(0);
    // The place is stored, and the other flag is on.
    expect(answers(server.player.requests)).toContain('there is no tool "container_run"');
    expect(daemon.calls()).toEqual([]);
  });

  it("runs a command in the container after the yes of the person, who sees where", async () => {
    await turn("backend.docker", "on");
    const server = await shop.modelSays(uses);
    const done = await shop.cli(["run", "Τρέξε το σε container"], {
      isTerminal: true,
      replies: [["Allow this once?", "y"]],
    });
    expect(done.exit, done.out + done.err).toBe(0);
    expect(done.out + done.err).toContain('Run in a new container (place "tests"');
    expect(answers(server.player.requests)).toContain("ένα\nτέλος");
    // The last question to Docker is whether the container is gone.
    expect(daemon.calls().map(([word]) => word)).toEqual(["version", "image", "run", "ps"]);
  });

  it("tells the person why it could not begin, and does not say that something is not known", async () => {
    // There is no socket at this place, as when Docker does not run.
    const words = [
      "places",
      "add",
      "away",
      "--image",
      IMAGE,
      "--program",
      daemon.place.program ?? "",
    ];
    expect((await cli(...words, "--socket", join(shop.at.home, "no.sock"))).exit).toBe(0);
    const server = await shop.modelSays([
      ...uses.slice(0, 2),
      calls(call("s3", "container_run"), args({ ...wish, place: "away" })),
      says(text("Έτοιμο.")),
    ]);
    const done = await shop.cli(["run", "Τρέξε το σε container"], {
      isTerminal: true,
      replies: [["Allow this once?", "y"]],
    });
    const seen = (done.out + done.err).replace(/\s+/g, " ");
    expect(seen).toContain(
      "✗ tool_search: Docker is not running: its socket is not there. Start Docker",
    );
    expect(seen).toContain("(ERR_SANDBOX_UNAVAILABLE)");
    expect(seen).not.toContain("nobody knows what became of a change");
    // The model reads the same reason, and nothing about what may have happened.
    expect(answers(server.player.requests)).toContain("Docker is not running");
    expect(answers(server.player.requests)).not.toContain("It was not certain");
    expect((await cli("places", "remove", "away")).exit).toBe(0);
  });

  it("starts nothing when nobody is there to say yes", async () => {
    const before = daemon.calls().length;
    const server = await shop.modelSays(uses);
    await cli("run", "Τρέξε το σε container");
    expect(answers(server.player.requests)).toContain("not allowed");
    expect(daemon.calls()).toHaveLength(before);
  });

  const find = [search("s1", { query: "another computer ssh container" }), says(text("Έτοιμο."))];
  const found = async (...words: string[]) => {
    const server = await shop.modelSays(find);
    const done = await cli("run", "Βρες πού μπορείς να τρέξεις εντολές", ...words);
    expect(done.exit, done.err).toBe(0);
    return { said: done.err, answer: answers(server.player.requests) };
  };

  it("has no other computer with --local-only, says so, and still has the container", async () => {
    const free = await found();
    expect(free.answer).toContain("remote_run");
    expect(free.said).not.toContain("no other computer");
    const home = await found("--local-only");
    expect(home.answer).not.toContain("remote_run");
    expect(home.answer).toContain("container_run");
    expect(home.said).toContain("no other computer");
  });

  it("keeps that word for the whole conversation, and a new one is free of it", async () => {
    await found("--local-only");
    for (const _ of ["the second message", "the third"]) {
      const next = await found("--continue");
      expect(next.answer).toContain("container_run");
      expect(next.answer).not.toContain("remote_run");
      expect(next.said).toContain("nothing of this conversation may leave this computer");
    }
    const { runs } = await shop.at.system.call("run.list", { limit: 1 });
    const touch = calls(call("b1", "bash"), args({ command: "touch γ.txt" }));
    const server = await shop.modelSays([touch, says(text("Έγινε.")), ...find]);
    const at = new Opened(shop);
    try {
      await at.desk.open(runs[0]?.session_id);
      const task = at.desk.submit("Φτιάξε το γ.txt");
      await at.asks();
      await at.desk.queue("Μετά βρες το πάλι");
      at.answers(true);
      await task;
      expect(at.lines.join("\n").split("no other computer is there")).toHaveLength(3);
    } finally {
      await at.desk.close(5_000);
      await at.kernel.close();
    }
    expect(answers(server.player.requests)).toContain("container_run");
    expect(answers(server.player.requests)).not.toContain("remote_run");
    expect((await found()).answer).toContain("remote_run");
  });

  it("has no tool server on another computer either, and keeps the one that is here", async () => {
    const at = join(shop.at.home, "config/mcp.json");
    // Nothing is ever asked at either address: nobody is here who could allow the call.
    const [far, near] = [{ url: "https://tools.example/mcp" }, { url: "http://127.0.0.1:9/mcp" }];
    writeFileSync(at, JSON.stringify({ mcpServers: { far, near } }));
    try {
      const free = await found();
      expect(free.said).toContain("the server far is not there: ");
      expect(free.said).toContain("the server near is not there: ");
      const home = await found("--local-only");
      expect(home.said).toContain(
        "the server far is not there, because nothing of this conversation may",
      );
      expect(home.said).toContain("the server near is not there: ");
      const next = await found("--continue");
      expect(next.said).toContain(
        "the server far is not there, because nothing of this conversation may",
      );
    } finally {
      rmSync(at);
    }
  });

  it("says that the word ends when the person names a model on another computer", async () => {
    await found("--local-only");
    const file = JSON.parse(readFileSync(join(shop.at.home, "config/models.json"), "utf8"));
    const price = { input_per_mtok: 1, cached_input_per_mtok: 0.1, output_per_mtok: 5 };
    file.providers.push({
      ...{ id: "far", dialect: "openai", base_url: "https://models.example/v1", secret: "far.key" },
      models: [{ id: "big", price: { ...price, as_of: "2026-12-01" } }],
    });
    shop.limits({ day: { max_cost_usd: 1_000 } });
    shop.models(file);
    // Its key is missing, so nothing is asked there.
    const named = await cli("run", "Και μετά;", "--continue", "--model", "far/big");
    expect(named.err.replaceAll(/\s+/g, " ")).toContain(
      "--local-only ends here, because you have named far/big, which is on another computer",
    );
  });

  it("is free of that word when the person has named a model on another computer", () => {
    const before = { contract: { privacy: { local_only: true, allowed_providers: ["here"] } } };
    const setup = { stays_home: true } as Setup;
    expect(keepsHome(before.contract, { setup }, { isLocal: true })).toBe(true);
    expect(keepsHome(before.contract, { setup }, { isLocal: false })).toBe(false);
    // Whoever only chose a model on this computer has not said it. Without a record nobody knows, so the contract counts.
    expect(keepsHome(before.contract, { setup: {} as Setup }, { isLocal: true })).toBe(false);
    expect(keepsHome(before.contract, { setup: null }, { isLocal: true })).toBe(true);
  });

  it("keeps that word when a run that was cut off goes on", async () => {
    await shop.modelSays([calls(call("b1", "bash"), args({ command: "touch β.txt" }))]);
    const run_id = await cutOff(shop, "Φτιάξε το β.txt", undefined, ["--local-only"]);
    const server = await shop.modelSays([says(text("Έτοιμο."))]);
    const done = await cli("resume", run_id);
    expect(done.exit, done.err).toBe(0);
    expect(done.err).toContain("no other computer");
    expect(JSON.stringify(server.player.requests[0]?.request.tools)).not.toContain("remote_run");
  });
});
