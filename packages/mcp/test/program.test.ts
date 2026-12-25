/** The end of a server program and of everything that it had started, proved by the system. */
import { afterEach, describe, expect, it } from "vitest";
import { isStillOurs, ServerProgram } from "../src/program.ts";
import { bring, closeServers, folder, isAlive, program } from "./support/servers.ts";

afterEach(closeServers);

function start(behavior: Parameters<typeof program>[0]) {
  const { settings, log } = program(behavior);
  const place = folder();
  bring(place, [settings]);
  const server = new ServerProgram({
    command: settings.command,
    args: settings.args ?? [],
    folder: place,
    env: { PATH: "/usr/bin:/bin" },
    maxMessageBytes: 1_000,
    stopMs: 300,
  });
  return { server, log };
}

/** Until the program has written so many lines. */
async function hasSaid(log: () => readonly object[], lines: number): Promise<void> {
  while (log().length < lines) await new Promise((done) => setTimeout(done, 20));
}

describe("the proof before a kill", () => {
  const started = "Wed Dec 23 19:00:00 2026";
  const [helper, other] = [`700 701 ${started}`, `700 702 ${started}`];

  it("is somebody who has been in the group since its first program ended", () => {
    expect(isStillOurs(700, [helper, other], [helper])).toBe(true);
    expect(isStillOurs(700, [helper], [other])).toBe(false);
    expect(isStillOurs(700, [helper], ["700 701 Wed Dec 23 19:00:05 2026"])).toBe(false);
    expect(isStillOurs(700, [], [helper])).toBe(false);
  });

  it("does not count when a stranger has the number of the group", () => {
    const stranger = `700 700 ${started}`;
    expect(isStillOurs(700, [stranger, helper], [stranger, helper])).toBe(false);
    expect(isStillOurs(700, [helper], [helper, stranger])).toBe(false);
  });
});

describe("a server program", () => {
  it("that ends when its input closes was not killed", async () => {
    const { server, log } = start({ mode: "hang-call" });
    await server.transport.start();
    await hasSaid(log, 1);
    expect(await server.stop()).toEqual({ ended: true, killed: false });
    expect(isAlive(log()[0]?.pid)).toBe(false);
    // Asked again, it says the same and sends nothing.
    expect(await server.stop()).toEqual({ ended: true, killed: false });
  });

  it("that dies by itself does not leave its helper alone", async () => {
    const { server, log } = start({ mode: "crash-start", stubborn: true });
    await server.transport.start();
    expect(await server.ended).toEqual({ ended: true, killed: true });
    const helper = log().find(({ method }) => method === "helper");
    expect(isAlive(helper?.pid)).toBe(false);
    expect(server.stderr).toContain("no settings");
  });

  it("that never began has nothing to end", async () => {
    const server = new ServerProgram({
      command: "/no/such/program",
      args: [],
      folder: "/",
      env: {},
      maxMessageBytes: 1_000,
      stopMs: 100,
    });
    await expect(server.transport.start()).rejects.toMatchObject({ code: "ERR_MCP_START" });
    expect(await server.stop()).toEqual({ ended: true, killed: false });
  });
});
