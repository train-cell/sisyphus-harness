/**
 * The command `web` gives its server what the page needs (plan Appendix C): the system connection, which the sessions read through, and
 * the way to go on in a session. The program runs as a process of its own, in a temporary home. The test reads the page the way a browser
 * does: it signs in with the code that the program prints, and reads the routes.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Workshop } from "../support/workshop.ts";

const PROGRAM = join(import.meta.dirname, "../../src/bin.ts");

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(() => shop.close());

interface Started {
  readonly origin: string;
  readonly code: string;
  readonly child: ChildProcess;
}

/** Starts `web` as a process and waits until it prints where the page is and the code for signing in. */
function startWeb(): Promise<Started> {
  const child = spawn(process.execPath, [PROGRAM, "web", "--port", "0", "--print-code"], {
    env: { ...shop.env, NO_COLOR: "1" },
    cwd: shop.root,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let said = "";
  return new Promise<Started>((done, fail) => {
    const look = () => {
      const origin = /the page is open at (http:\/\/127\.0\.0\.1:\d+)/.exec(said)?.[1];
      const code = /code for the page: (\S+)/.exec(said)?.[1];
      if (origin !== undefined && code !== undefined) done({ origin, code, child });
    };
    const more = (bytes: Buffer) => {
      said += bytes.toString("utf8");
      look();
    };
    child.stdout.on("data", more);
    child.stderr.on("data", more);
    child.once("exit", (status) => fail(new Error(`web ended early (${status}): ${said}`)));
  });
}

/** Signs in with the code, as the page does, and returns a way to ask the page's routes with its cookie and token. */
async function signedIn(started: Started) {
  const sign = await fetch(`${started.origin}/api/v1/auth/session`, {
    method: "POST",
    headers: { origin: started.origin, "content-type": "application/json" },
    body: JSON.stringify({ code: started.code }),
  });
  expect(sign.status).toBe(201);
  const cookie = (sign.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const { data } = (await sign.json()) as { data: { csrf_token: string } };
  return (path: string, init: { method?: string; body?: unknown } = {}) =>
    fetch(`${started.origin}${path}`, {
      method: init.method ?? "GET",
      headers: {
        origin: started.origin,
        cookie,
        "x-csrf-token": data.csrf_token,
        "content-type": "application/json",
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
}

const running: ChildProcess[] = [];
afterEach(() => {
  for (const child of running.splice(0)) child.kill("SIGINT");
});

describe("the page that the command starts", () => {
  it("reads its sessions through the system connection that the command gives", async () => {
    const started = await startWeb();
    running.push(started.child);
    const get = await signedIn(started);
    const listed = await get("/api/v1/sessions");
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as { data: unknown };
    expect(body.data).toBeDefined();
  });

  it("goes on in a session through the port that the command gives, so the route is not unavailable", async () => {
    const started = await startWeb();
    running.push(started.child);
    const get = await signedIn(started);
    const message = await get("/api/v1/sessions/session-that-is-not-here/messages", {
      method: "POST",
      body: { command_id: randomUUID(), text: "hello" },
    });
    const body = (await message.json()) as { error?: { code: string } };
    expect(message.status).toBe(404);
    expect(body.error?.code).toBe("ERR_NOT_FOUND");
  });
});

describe("the home-network address", () => {
  /** Runs `web` as a process and returns what it printed and how it ended. */
  function refused(args: readonly string[]): { status: number | null; said: string } {
    // The refusal comes before any project is read, so the process needs no project folder of its own.
    const run = spawnSync(process.execPath, [PROGRAM, "web", ...args], {
      env: { ...shop.env, NO_COLOR: "1" },
      cwd: import.meta.dirname,
      encoding: "utf8",
    });
    return { status: run.status, said: `${run.stdout}${run.stderr}` };
  }

  it("is refused for an address that is not this computer's private one, and says which rule refused it", () => {
    const cases: readonly [readonly string[], string][] = [
      [["--home-lan", "0.0.0.0", "--cert", "c.pem", "--key", "k.pem"], "ERR_HOME_WILDCARD"],
      [["--home-lan", "127.0.0.1", "--cert", "c.pem", "--key", "k.pem"], "ERR_HOME_LOOPBACK"],
      [["--home-lan", "8.8.8.8", "--cert", "c.pem", "--key", "k.pem"], "ERR_HOME_PUBLIC"],
    ];
    for (const [args, code] of cases) {
      const answer = refused(args);
      expect(answer.status).not.toBe(0);
      expect(answer.said).toContain(code);
    }
  });

  it("needs its certificate and key with the address, and the other flags need the address", () => {
    const bare = refused(["--home-lan", "192.168.1.20"]);
    expect(bare.status).not.toBe(0);
    expect(bare.said).toContain("--cert and --key");
    const orphan = refused(["--cert", "c.pem"]);
    expect(orphan.status).not.toBe(0);
    expect(orphan.said).toContain("go with --home-lan");
  });
});
