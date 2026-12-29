/**
 * A page of a workshop, as a person starts it: the real `web` command in the workshop's home. The test reads the address and the code that
 * the command prints, and signs in as the page does. Only the processes that this file started are stopped, by their own handles.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { expect } from "vitest";
import type { Workshop } from "./workshop.ts";

const PROGRAM = join(import.meta.dirname, "../../src/bin.ts");

export interface Page {
  readonly origin: string;
  /** The address for paired devices, when the command was started with one. */
  readonly homeOrigin: string | null;
  readonly code: string;
  readonly child: ChildProcess;
}

/** Starts `web` on a free port and waits until it prints where the page is and the code for signing in. `more` are further options, and `program` is the one of another installation. */
export function startPage(
  shop: Workshop,
  more: readonly string[] = [],
  program = PROGRAM,
): Promise<Page> {
  const words = [program, "web", "--port", "0", "--print-code", ...more];
  const child = spawn(process.execPath, words, {
    env: { ...shop.env, NO_COLOR: "1" },
    cwd: shop.root,
    stdio: ["pipe", "pipe", "pipe"],
  });
  running.push(child);
  let said = "";
  return new Promise<Page>((done, fail) => {
    const look = () => {
      const origin = /the page is open at (http:\/\/127\.0\.0\.1:\d+)/.exec(said)?.[1];
      const code = /code for the page: (\S+)/.exec(said)?.[1];
      const homeOrigin = /on the home network: (https:\/\/[^\s/]+)/.exec(said)?.[1] ?? null;
      if (origin !== undefined && code !== undefined) done({ origin, homeOrigin, code, child });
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

const running: ChildProcess[] = [];

/** Stops every page that this file started, and waits until each one has ended. */
export async function stopPages(): Promise<void> {
  for (const child of running.splice(0)) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const ended = new Promise<void>((done) => child.once("exit", () => done()));
    child.kill("SIGINT");
    await ended;
  }
}

/** Signs in with the code, as the page does, and returns a way to ask the page's routes with its cookie and token. */
export async function signedIn(page: Page) {
  const sign = await fetch(`${page.origin}/api/v1/auth/session`, {
    method: "POST",
    headers: { origin: page.origin, "content-type": "application/json" },
    body: JSON.stringify({ code: page.code }),
  });
  expect(sign.status).toBe(201);
  const cookie = (sign.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const { data } = (await sign.json()) as { data: { csrf_token: string } };
  return (
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ) =>
    fetch(`${page.origin}${path}`, {
      method: init.method ?? "GET",
      headers: {
        ...init.headers,
        origin: page.origin,
        cookie,
        "x-csrf-token": data.csrf_token,
        "content-type": "application/json",
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
}
