/**
 * `web` as the desktop shell starts it (plan H13, M7.7): `--json --print-code` answers one line with the address and the code, each
 * line on its stdin asks for one more code, and `--stop-when-stdin-closes` ends the command when its parent is gone. The command is a
 * process of its own in a temporary home, with the real kernel and the real sign-in of the page.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Workshop } from "../support/workshop.ts";

const PROGRAM = new URL("../../src/bin.ts", import.meta.url).pathname;

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterAll(() => shop.close());

/** Every process that this file has started, so that a failing test leaves none behind. */
const started: number[] = [];
afterEach(() => {
  for (const pid of started.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // intentionally ignored: the process has ended already, which is what the test wants
    }
  }
});

/** What a process has written so far, and a way to wait until the text says what the test needs. */
class Said {
  out = "";
  err = "";
  readonly #waiting = new Set<() => void>();

  constructor(child: ChildProcess) {
    child.stdout?.on("data", (bytes: Buffer) => this.#add("out", bytes));
    child.stderr?.on("data", (bytes: Buffer) => this.#add("err", bytes));
  }

  #add(stream: "out" | "err", bytes: Buffer): void {
    this[stream] += bytes.toString("utf8");
    for (const wake of this.#waiting) wake();
  }

  /** Resolves with the first value that `look` gives for the text so far. Fails when the process ends first. */
  until<T>(look: () => T | undefined, ended: Promise<unknown>): Promise<T> {
    return new Promise<T>((done, fail) => {
      const check = () => {
        const found = look();
        if (found === undefined) return;
        this.#waiting.delete(check);
        done(found);
      };
      this.#waiting.add(check);
      void ended.then(() => {
        this.#waiting.delete(check);
        fail(new Error(`the command ended before it said it: ${this.out}${this.err}`));
      });
      check();
    });
  }
}

interface Started {
  readonly child: ChildProcess;
  readonly said: Said;
  /** The exit status, once the command has ended. */
  readonly ended: Promise<number | null>;
}

function startWeb(words: readonly string[]): Started {
  const child = spawn(process.execPath, [PROGRAM, "web", "--port", "0", ...words], {
    env: { ...shop.env, NO_COLOR: "1" },
    cwd: shop.root,
    stdio: ["pipe", "pipe", "pipe"],
  });
  if (child.pid !== undefined) started.push(child.pid);
  const ended = new Promise<number | null>((done) => {
    child.once("exit", (status) => done(status));
  });
  return { child, said: new Said(child), ended };
}

/** The lines of stdout that are whole JSON values so far. */
function jsonLines(text: string): Record<string, unknown>[] {
  return text
    .split("\n")
    .slice(0, -1)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** Signs in with a code at the address of the page, as the page does. Returns the status of the answer. */
async function signInWith(url: string, code: string): Promise<number> {
  const origin = url.replace(/\/$/, "");
  const answer = await fetch(`${origin}/api/v1/auth/session`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
  return answer.status;
}

describe("the answer of the web command for the desktop shell", () => {
  it("answers the address and the code in one JSON line with --json --print-code", async () => {
    const web = startWeb(["--json", "--print-code"]);
    const answer = await web.said.until(() => jsonLines(web.said.out)[0], web.ended);
    expect(Object.keys(answer).sort()).toEqual(["code", "url"]);
    expect(answer.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(answer.code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(await signInWith(String(answer.url), String(answer.code))).toBe(201);
    web.child.kill("SIGINT");
    await web.ended;
  });

  it("answers the address alone with --json, and no code is printed without --print-code", async () => {
    const web = startWeb(["--json"]);
    const answer = await web.said.until(() => jsonLines(web.said.out)[0], web.ended);
    expect(Object.keys(answer)).toEqual(["url"]);
    web.child.kill("SIGINT");
    await web.ended;
  });

  it("gives one more code for each line on stdin, and only the newest code signs in", async () => {
    const web = startWeb(["--json", "--print-code"]);
    const first = (await web.said.until(() => jsonLines(web.said.out)[0], web.ended)) as {
      url: string;
      code: string;
    };
    web.child.stdin?.write("\n");
    const second = (await web.said.until(() => jsonLines(web.said.out)[1], web.ended)) as {
      code: string;
    };
    expect(second.code).not.toBe(first.code);
    expect(await signInWith(first.url, first.code)).toBe(401);
    expect(await signInWith(first.url, second.code)).toBe(201);
    web.child.kill("SIGINT");
    await web.ended;
  });
});

describe("the end of the web command with its parent", () => {
  it("ends with status 0 when its stdin is closed, with --stop-when-stdin-closes", async () => {
    const web = startWeb(["--print-code", "--stop-when-stdin-closes"]);
    await web.said.until(
      () => (/the page is open at/.test(web.said.out) ? true : undefined),
      web.ended,
    );
    web.child.stdin?.end();
    expect(await web.ended).toBe(0);
  });

  it("keeps running when its stdin is closed and the flag is not given", async () => {
    const web = startWeb(["--json", "--print-code"]);
    const answer = (await web.said.until(() => jsonLines(web.said.out)[0], web.ended)) as {
      url: string;
    };
    web.child.stdin?.end();
    const health = await fetch(`${answer.url}api/v1/health`);
    expect(health.status).toBe(200);
    expect(web.child.exitCode).toBeNull();
    web.child.kill("SIGINT");
    await web.ended;
  });

  it("ends by itself when the process that started it is killed with SIGKILL", async () => {
    // The parent is a node program of this test. It starts `web`, forwards what `web` says, and waits. It is killed below.
    const parentWords = [
      "-e",
      [
        "const { spawn } = require('node:child_process');",
        "const web = spawn(process.execPath, [process.argv[1], 'web', '--port', '0', '--print-code', '--stop-when-stdin-closes'], { stdio: ['pipe', 'pipe', 'inherit'] });",
        "console.log('web-pid ' + web.pid);",
        "web.stdout.pipe(process.stdout);",
        "web.once('exit', () => process.exit(3));",
        "setInterval(() => undefined, 1000);",
      ].join("\n"),
      PROGRAM,
    ];
    const parent = spawn(process.execPath, parentWords, {
      env: { ...shop.env, NO_COLOR: "1" },
      cwd: shop.root,
      stdio: ["ignore", "pipe", "inherit"],
    });
    if (parent.pid !== undefined) started.push(parent.pid);
    const parentEnded = new Promise<unknown>((done) => parent.once("exit", done));
    const parentSaid = new Said(parent);
    const webPid = Number(
      /web-pid (\d+)/.exec(
        await parentSaid.until(
          () => (/web-pid \d+/.test(parentSaid.out) ? parentSaid.out : undefined),
          parentEnded,
        ),
      )?.[1],
    );
    started.push(webPid);
    await parentSaid.until(
      () => (/the page is open at/.test(parentSaid.out) ? true : undefined),
      parentEnded,
    );

    parent.kill("SIGKILL");
    await parentEnded;

    // Waits until the command has ended: a process that is gone answers "no such process".
    for (;;) {
      try {
        process.kill(webPid, 0);
      } catch {
        break;
      }
      await new Promise((done) => setTimeout(done, 50));
    }
  });
});
