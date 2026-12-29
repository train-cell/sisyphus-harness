/**
 * Reconnecting loses no event (plan §18 G:M7#3, Appendix C "No gap between catch-up and live display"). One run is open in the Studio and on a
 * phone at once. It is cut in the middle of a word, of a tool and of a question, and each time something else goes away and comes back: the
 * line between the pages and the server breaks, the kernel is killed, the server ends, the browser closes its tab, and the tab sleeps as a
 * browser lets it sleep behind others.
 * Meanwhile the run goes on. At the end both pages have to show what a page shows that is opened only then and reads the record alone.
 */
import { randomUUID } from "node:crypto";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import type { Socket } from "node:net";
import type { BrowserContext, Page } from "@playwright/test";
import { PAGE_FOLDER, readPage } from "../../../packages/bff/src/page.ts";
import type { WebServer } from "../../../packages/bff/src/server.ts";
import type { Question } from "../../../packages/bff/src/wire.ts";
import { testCertificate } from "../../../packages/bff/test/support/home.ts";
import { Lab, type Worker } from "../../../packages/bff/test/support/lab.ts";
import { ALL, closeServers } from "../../../packages/bff/test/support/web.ts";
import { kernelHome } from "../../../packages/runtime/test/support/kernel-run.ts";
import { expect, prefers, signIn, test } from "./support/pages.ts";
import { homeOf, pairPhone, TRUSTING, wordsFor } from "./support/phone.ts";

const RUN = "run-cut";
const project = { id: "demo", name: "demo", branch: async () => "main" };
const LONG = { timeout: 60_000 };

test.describe("a run that is followed on two pages while something goes away", () => {
  test.use(TRUSTING);

  let lab: Lab;
  let server: WebServer;
  let worker: Worker;
  const asked = new Map<number, { readonly by: Worker; readonly question: Question }>();
  const { cert, key } = testCertificate();

  /** Every connection that the server has taken, and none while the line is cut. */
  const connections = new Set<Socket>();
  let isCut = false;
  const meets = (message: unknown) => {
    const { socket } = message as { readonly socket: Socket };
    if (isCut) return void socket.destroy();
    connections.add(socket);
    socket.once("close", () => connections.delete(socket));
  };

  /** The same addresses each time, as a person starts the program again. */
  async function serve(port = 0, homePort = 0): Promise<void> {
    server = await lab.serve({
      page: await readPage(PAGE_FOLDER),
      ports: { ...lab.ports, project },
      port,
      home: { address: "127.0.0.1", port: homePort, cert, key },
      // It looks for a lost kernel as seldom as the real one, and not as the other tests want it.
      follow: {},
    });
  }
  test.beforeAll(async () => {
    subscribe("net.server.socket", meets);
    // Only a home that keeps its key has questions that the next kernel still believes, as that of a person does.
    lab = Lab.in(await kernelHome({ keepsSecrets: true }));
    await serve();
    worker = await lab.run(RUN);
  });
  test.afterAll(async () => {
    unsubscribe("net.server.socket", meets);
    await lab.close();
  });

  /** What stands in the course of the run, one entry after the other. */
  const course = (page: Page) => page.locator("main ol.space-y-4 > li");
  const turns = (phone: Page) => phone.locator("ol.plain > li.turn");
  const openStudio = (page: Page) => signIn(page, `${server.origin}/runs/${RUN}`, server.code(ALL));
  async function openPhone(context: BrowserContext, name: string): Promise<Page> {
    const phone = await context.newPage();
    await phone.setViewportSize({ width: 390, height: 844 });
    await pairPhone(phone, server, await wordsFor(server, true), name);
    await phone.getByRole("button", { name: "Chat" }).click();
    return phone;
  }

  async function asks(nth: number): Promise<void> {
    const question = await lab.question(RUN, `git push origin branch${nth}`);
    asked.set(nth, { by: worker, question });
  }
  /** Somebody says no in the terminal. */
  const saysNo = ({ approval_id, decision_revision }: Question) =>
    lab.at.owner.call("trust.approval_resolve", {
      ...{ command_id: `no-${approval_id}`, approval_id, decision: "denied", decision_revision },
      ...{ decided_by: { kind: "owner", id: "owner" }, decided_by_surface: "tui" },
      decided_utc: new Date().toISOString(),
    });

  /** What is cut in the middle: how it begins, how both pages show that, how it goes on meanwhile, and how it looks whole. */
  const MOMENTS = {
    word: {
      begins: (nth: number) => worker.says(`beginning${nth}`),
      goesOn: (nth: number) => worker.says(`end${nth}. `),
      early: (nth: number) => `beginning${nth}`,
      late: (nth: number) => `beginning${nth}end${nth}.`,
    },
    tool: {
      begins: async (nth: number) => {
        const payload = { turn: 1, call: nth, tool: "read", summary: `read ${nth}.txt` };
        await worker.event({ event_type: "tool_start", payload });
        await worker.says(`reads${nth}. `);
      },
      goesOn: async (nth: number) => {
        const payload = { turn: 1, call: nth, tool: "read", ok: false, code: `ERR_CUT_${nth}` };
        await worker.event({ event_type: "tool_result", payload });
        await worker.says(`has read${nth}. `);
      },
      early: (nth: number) => `reads${nth}.`,
      late: (nth: number) => `has read${nth}.`,
    },
    question: {
      begins: async (nth: number) => {
        await asks(nth);
        await worker.says(`asks${nth}. `);
      },
      goesOn: async (nth: number) => {
        const { by, question } = asked.get(nth) ?? {};
        if (question === undefined) throw new Error("nothing was asked");
        if (by !== worker) {
          // The program has taken the run up again. What it had asked before counts no more, so it asks once more.
          await expect(saysNo(question)).rejects.toThrow("the time for this approval is over");
          await asks(nth);
        }
        await saysNo(asked.get(nth)?.question ?? question);
        await worker.says(`was told${nth}. `);
      },
      early: (nth: number) => `asks${nth}.`,
      late: (nth: number) => `was told${nth}.`,
    },
  } as const;

  type Both = { studio: Page; phone: Page };
  /** What goes away, with what happens before it comes back. */
  const CUTS: Readonly<Record<string, (at: Both, goesOn: () => Promise<void>) => Promise<Both>>> = {
    "the line": async (at, goesOn) => {
      isCut = true;
      for (const socket of connections) socket.destroy();
      await goesOn();
      // The Studio says so. Both go on by themselves, each after the last event that it has.
      await expect(at.studio.getByText(/The page tries again/)).toBeVisible(LONG);
      isCut = false;
      return at;
    },
    "the kernel": async (at, goesOn) => {
      await lab.crash();
      // The longer it is away, the more seldom the server looks for it, so the run goes on before the server has found it.
      await at.studio.waitForTimeout(4_000);
      await lab.start();
      // Its program takes the run up again, because the new kernel knows none of the tokens of the old one.
      // stands in: the program that has seen its kernel go and has laid its run down. The kernel resumes only such a run.
      lab.ledger("UPDATE runs SET state = 'paused' WHERE run_id = ?", RUN);
      worker = await lab.resume(RUN, randomUUID());
      await goesOn();
      return at;
    },
    "the server of the page": async ({ studio, phone }, goesOn) => {
      const port = Number(new URL(server.origin).port);
      const homePort = Number(new URL(homeOf(server)).port);
      await closeServers();
      await goesOn();
      await serve(port, homePort);
      // Another server knows none of the old sessions, so both have to show themselves again. The addresses stay.
      await expect(studio.getByRole("heading", { level: 1 })).toHaveText("Sign in", LONG);
      await studio.getByRole("textbox").fill(server.code(ALL));
      await studio.keyboard.press("Enter");
      await expect(phone.getByRole("heading", { name: "Pair this phone" })).toBeVisible(LONG);
      await pairPhone(phone, server, await wordsFor(server, true), "The same phone");
      await phone.getByRole("button", { name: "Chat" }).click();
      return { studio, phone };
    },
    "the browser": async ({ studio, phone }, goesOn) => {
      const context = studio.context();
      await studio.close();
      await phone.goto("about:blank");
      await goesOn();
      const again = await context.newPage();
      await again.goto(`${server.origin}/runs/${RUN}`);
      await phone.goBack();
      await phone.getByRole("button", { name: "Chat" }).click();
      return { studio: again, phone };
    },
    "a tab that sleeps": async (at, goesOn) => {
      const tabs = await Promise.all(
        [at.studio, at.phone].map((page) => page.context().newCDPSession(page)),
      );
      for (const tab of tabs) await tab.send("Page.setWebLifecycleState", { state: "frozen" });
      await goesOn();
      for (const tab of tabs) await tab.send("Page.setWebLifecycleState", { state: "active" });
      return at;
    },
  };

  test("shows every event once, whatever is cut and whatever goes away", async ({
    context,
    browser,
  }) => {
    test.setTimeout(600_000);
    await prefers(context, { language: "en" });
    let at: Both = { studio: await context.newPage(), phone: await openPhone(context, "Mine") };
    await openStudio(at.studio);
    let nth = 0;
    const happened: string[] = [];
    for (const [part, cut] of Object.entries(CUTS)) {
      for (const [name, moment] of Object.entries(MOMENTS)) {
        nth += 1;
        happened.push(moment.late(nth));
        await test.step(`${part} goes away in the middle of a ${name}`, async () => {
          await moment.begins(nth);
          await expect(course(at.studio).filter({ hasText: moment.early(nth) })).toHaveCount(
            1,
            LONG,
          );
          await expect(turns(at.phone).filter({ hasText: moment.early(nth) })).toHaveCount(1, LONG);
          at = await cut(at, () => moment.goesOn(nth));
          await expect(course(at.studio).filter({ hasText: moment.late(nth) })).toHaveCount(
            1,
            LONG,
          );
          await expect(turns(at.phone).filter({ hasText: moment.late(nth) })).toHaveCount(1, LONG);
          // What was read again after the break stands there once, also on a page that is not opened anew before the end.
          for (const pages of [course(at.studio), turns(at.phone)]) {
            const shown = (await pages.allInnerTexts()).join("\n");
            for (const what of happened) expect(shown.split(what), what).toHaveLength(2);
          }
          // Nobody can answer what was answered meanwhile.
          await expect(at.studio.getByRole("article")).toHaveCount(0);
        });
      }
    }
    // Two pages that have seen none of it. They read the record from its first event.
    const other = await browser.newContext(TRUSTING);
    await prefers(other, { language: "en" });
    const fresh: Both = { studio: await other.newPage(), phone: await openPhone(other, "New") };
    await openStudio(fresh.studio);
    const last = `was told${nth}.`;
    await expect(course(fresh.studio).filter({ hasText: last })).toHaveCount(1, LONG);
    await expect(turns(fresh.phone).filter({ hasText: last })).toHaveCount(1, LONG);
    const read = await course(fresh.studio).allInnerTexts();
    expect(await course(at.studio).allInnerTexts()).toEqual(read);
    expect(await turns(at.phone).allInnerTexts()).toEqual(await turns(fresh.phone).allInnerTexts());
    // Each thing that happened while something was away stands there once, and in its order.
    const whole = read.join("\n");
    const places = happened.map((what) => whole.indexOf(what));
    expect(places).not.toContain(-1);
    expect(places).toEqual(places.toSorted((one, other) => one - other));
    for (const what of happened) expect(whole.split(what), what).toHaveLength(2);
    expect(happened).toHaveLength(15);
    await other.close();
    await worker.ends();
  });
});
