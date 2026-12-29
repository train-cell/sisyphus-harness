/**
 * Takes the picture for `/screenshot` (plan §13 function 6): it asks the kernel what works now, draws a page of it without anything private
 * (`screen-page.ts`), and opens that page in the browser of the harness, which can reach this one page and nothing else. The screen of the
 * computer is never looked at.
 */
import { randomBytes } from "node:crypto";
import { rmdir } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { BrowserError, BrowserRun } from "@harness/browser";
import { GatewayError } from "@harness/gateways";
import {
  ownerRulesOf,
  type Picture,
  pluginFolder,
  type ScreenPort,
} from "@harness/gateways/whatsapp";
import type { KernelClient } from "@harness/protocol";
import { CORE_TOOLS } from "@harness/tools";
import { eventsOf } from "../runs.ts";
import { localTime } from "../show/look.ts";
import type { NamedProject } from "./phone-projects.ts";
import { pageOfNow, type ShownNow, type ShownRun, type ShownStep } from "./screen-page.ts";

const MOST_RUNS = 3;
const MOST_STEPS = 6;
const MOST_BYTES = 1024 * 1024;
const MOST_MS = 45_000;
const ENDED: ReadonlySet<string> = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "budget_exhausted",
]);

interface Around {
  readonly system: KernelClient;
  readonly appHome: string;
  readonly projects: () => Promise<readonly NamedProject[]>;
  readonly closing: AbortSignal;
}

export function screenOf(around: Around): ScreenPort {
  return {
    isAllowed: () => ownerRulesOf(around.appHome).allowsScreenshots,
    take: async (language) => {
      const page = pageOfNow(await nowOf(around), language);
      return drawn(page, around);
    },
  };
}

/** Draws an empty page and throws it away, so that the person learns at the computer whether a picture can be taken, and what is missing. */
export async function tryScreen(
  around: Pick<Around, "appHome" | "closing">,
): Promise<string | null> {
  const nothing = { at: "", waiting: 0, memoryFree: null, load: null, runs: [] };
  try {
    await drawn(pageOfNow(nothing, "en"), around);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function drawn(page: string, { appHome, closing }: Pick<Around, "appHome" | "closing">) {
  const signal = AbortSignal.any([closing, AbortSignal.timeout(MOST_MS)]);
  return pictureOf(page, join(pluginFolder(appHome), "tmp", "screen"), signal);
}

/** The runs of the person: those that work first, then the newest. The goal of a run is known here and goes no further. */
export async function nowOf({
  system,
  projects,
}: Pick<Around, "system" | "projects">): Promise<ShownNow> {
  const [{ machine }, { questions }, open, all, known] = await Promise.all([
    system.call("kernel.resource_status", {}),
    system.call("trust.approval_list", {}),
    system.call("run.list", { open: true, origin_id: "user", limit: MOST_RUNS }),
    system.call("run.list", { origin_id: "user", limit: 2 * MOST_RUNS }),
    projects(),
  ]);
  const ended = all.runs.filter(({ state }) => ENDED.has(state));
  const runs = [...open.runs, ...ended].slice(0, MOST_RUNS);
  const names = new Map(known.map(({ project_id, name }) => [project_id, name]));
  return {
    at: localTime(new Date().toISOString()),
    waiting: questions.length,
    memoryFree: machine.memory_free_percent,
    load: machine.load_per_core,
    runs: await Promise.all(
      runs.map(
        async ({ run_id, state, project_id, created_at }): Promise<ShownRun> => ({
          state,
          project: names.get(project_id) ?? null,
          begun: localTime(created_at),
          steps: await stepsOf(system, run_id),
        }),
      ),
    ),
  };
}

/** The last tools of a run and how each ended, by the names that come with the program and by no other word. */
async function stepsOf(system: KernelClient, run_id: string): Promise<readonly ShownStep[]> {
  const steps = new Map<string, ShownStep>();
  for await (const { event_type, payload } of eventsOf(system, run_id)) {
    if (event_type !== "tool_start" && event_type !== "tool_result") continue;
    const { tool, call_id, ok } = payload as Readonly<Record<string, unknown>>;
    const name = typeof tool === "string" && CORE_TOOLS.includes(tool) ? tool : null;
    const id = typeof call_id === "string" ? call_id : `${steps.size}`;
    const state = event_type === "tool_start" ? "works" : ok === true ? "done" : "failed";
    steps.set(id, { tool: name ?? steps.get(id)?.tool ?? null, state });
  }
  return [...steps.values()].slice(-MOST_STEPS);
}

/** Draws one page. Its address has a name that nobody can guess, and it is gone with the browser. */
export async function pictureOf(
  page: string,
  folder: string,
  signal: AbortSignal,
): Promise<Picture> {
  const path = `/${randomBytes(16).toString("hex")}`;
  const server = createServer((request, response) => {
    if (request.url !== path) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      ...{ "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
    });
    response.end(page);
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  const here = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  let browser: BrowserRun | undefined;
  try {
    browser = await BrowserRun.open({
      ...{ folder, signal, allowed: { loopback: true, privateNetworks: false } },
      mayReach: (target) => target === here,
    });
    const opened = await browser.navigate(`http://${here}${path}`);
    if (!opened.ok)
      throw new GatewayError(
        "ERR_SCREEN",
        `the page did not open: ${opened.reason ?? "no reason"}`,
      );
    const { image } = await browser.screenshot("phone", MOST_BYTES);
    const isPng = image.subarray(1, 4).toString("latin1") === "PNG";
    return { bytes: image, mimetype: isPng ? "image/png" : "image/jpeg" };
  } catch (error) {
    if (error instanceof BrowserError && error.problem === "missing")
      throw new GatewayError("ERR_NO_BROWSER", error.message);
    throw error;
  } finally {
    await browser?.close();
    server.close();
    server.closeAllConnections();
    // intentionally ignored: the folder can be gone already, and an empty one harms nobody
    await rmdir(folder).catch(() => undefined);
  }
}
