/**
 * The way of a phone in and out (plan Appendix C "One-time QR pairing", H13): the picture on the Devices page, what the phone does with it,
 * where the words and the tokens go and where they never go, and what stays on a phone after its sign-out. And the shell that opens without
 * a line. The kernel and both listeners are real; the picture is read by a reader of the tests, not by the library that has drawn it.
 */

import type { BrowserContext, Locator, Page } from "@playwright/test";
import { PAGE_FOLDER, type PageFile, readPage } from "../../../packages/bff/src/page.ts";
import type { WebServer } from "../../../packages/bff/src/server.ts";
import { CSRF_HEADER } from "../../../packages/bff/src/wire.ts";
import { testCertificate } from "../../../packages/bff/test/support/home.ts";
import { Lab } from "../../../packages/bff/test/support/lab.ts";
import { ALL, closeServers, Browser as Signed } from "../../../packages/bff/test/support/web.ts";
import { expect, isAccessible, prefers, signIn, test } from "./support/pages.ts";
import { homeOf, pairPhone, wordsFor } from "./support/phone.ts";
import { readCode } from "./support/qr-read.ts";

test.use({ ignoreHTTPSErrors: true });

test.describe("the pairing of a phone", () => {
  let lab: Lab;
  let server: WebServer;
  test.beforeAll(async () => {
    lab = await Lab.open();
    const { cert, key } = testCertificate();
    server = await lab.serve({
      page: await readPage(PAGE_FOLDER),
      home: { address: "127.0.0.1", port: 0, cert, key },
    });
  });
  test.afterAll(async () => {
    await closeServers();
    await lab.close();
  });

  /** What a camera reads in the picture: each square of it, as it is drawn. */
  async function readPicture(picture: Locator): Promise<string> {
    const { side, path } = await picture.evaluate((svg) => ({
      side: Number(svg.getAttribute("viewBox")?.split(" ")[2]),
      path: svg.querySelector("path")?.getAttribute("d") ?? "",
    }));
    const dark = new Set(
      [...path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map(([, x, y]) => `${y} ${x}`),
    );
    const border = Math.min(...[...dark].map((one) => Number(one.split(" ")[0])));
    // A camera needs four light squares around the code.
    expect(border).toBeGreaterThanOrEqual(4);
    return readCode(
      (row, column) => dark.has(`${row + border} ${column + border}`),
      side - 2 * border,
    );
  }
  const addressesOf = (phone: Page): string[] => {
    const asked: string[] = [];
    phone.on("request", (request) => asked.push(request.url()));
    return asked;
  };
  const listed = async () =>
    (
      await (await Signed.signIn(server)).read<{ devices: { name: string }[] }>("/devices")
    ).devices.map((one) => one.name);

  test("the picture on the Devices page brings the address and the four words, they stand in no request and no history, and the person still presses", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await signIn(page, `${server.origin}/settings/devices`, server.code(ALL));
    await page.getByRole("button", { name: "Make the words" }).click();
    const picture = page.getByRole("img", { name: /Picture for the camera of the phone/ });
    await expect(picture).toBeVisible();
    const words = (await page.locator("code").innerText()).trim();
    const read = await readPicture(picture);
    expect(read).toBe(`${homeOf(server)}/m/#${words.split(/\s+/).join("-")}`);
    await expect(
      page.getByText(`Or open this address in the phone: ${homeOf(server)}/m/`),
    ).toBeVisible();
    await isAccessible(page);

    const phone = await context.newPage();
    const asked = addressesOf(phone);
    await phone.goto(read);
    await expect(phone.getByLabel("The four words")).toHaveValue(words);
    await expect(phone.getByText("The picture has brought the four words.")).toBeVisible();
    // Nothing is paired by an address alone, and the words are out of the address and out of the history of the browser.
    expect(new URL(phone.url()).hash).toBe("");
    expect(await listed()).toEqual([]);
    await phone.getByLabel("Name of this phone").fill("Camera phone");
    await phone.getByRole("button", { name: "Pair phone" }).click();
    await expect(phone.locator("nav.tabs")).toBeVisible();
    expect(await listed()).toEqual(["Camera phone"]);

    // No address that the phone asked for has a word of the code, its token or another secret in it.
    await phone.getByRole("button", { name: "Chat" }).click();
    await phone.getByRole("button", { name: "Status" }).click();
    await expect(phone.getByText("It answers this phone")).toBeVisible();
    const token = await phone.evaluate(() => sessionStorage.getItem("phone.token") ?? "");
    expect(token.length).toBeGreaterThan(20);
    const secrets = [token, words.split(/\s+/).join("-"), encodeURIComponent(words)];
    expect(asked.length).toBeGreaterThan(5);
    expect(asked.filter((one) => secrets.some((secret) => one.includes(secret)))).toEqual([]);
    expect(asked.filter((one) => /token|csrf|secret/i.test(new URL(one).search))).toEqual([]);
    // The cookie of the session is nothing that the page can read, and nothing in the browser holds the token of the device.
    expect(await phone.evaluate(() => document.cookie)).toBe("");
    // The page of this computer has its own cookie at the same host. The one of the phone goes over HTTPS alone.
    const kept = (await context.cookies(`${homeOf(server)}/api/v1/`)).filter((one) => one.secure);
    expect(kept.map((one) => [one.httpOnly, one.sameSite, one.path])).toEqual([
      [true, "Strict", "/api/v1"],
    ]);
    await phone.close();
  });

  test("words that are used up, and an address with something else behind its sign, pair nothing", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const words = await wordsFor(server, false);
    const first = await context.newPage();
    await pairPhone(first, server, words, "First of two");
    await first.close();
    const second = await context.newPage();
    await second.goto(`${homeOf(server)}/m/#${words.split(" ").join("-")}`);
    await second.evaluate(() => sessionStorage.clear());
    await second.getByRole("button", { name: "Pair phone" }).click();
    await expect(second.getByRole("alert")).toContainText("they are used up");
    for (const behind of ["#a-b", "#<b>x</b>", "#one-two-three-four-five", "#ONE-TWO-THREE-FOUR"]) {
      await second.goto("about:blank");
      await second.goto(`${homeOf(server)}/m/${behind}`);
      await expect(second.getByLabel("The four words"), behind).toHaveValue("");
      expect(new URL(second.url()).hash).toBe("");
    }
    expect((await listed()).filter((one) => one === "First of two")).toHaveLength(1);
    await second.close();
  });

  test("a press without words says what is missing, and the button works afterwards; a phone without a name is called Phone", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const phone = await context.newPage();
    await phone.goto(`${homeOf(server)}/m/`);
    await phone.getByRole("button", { name: "Pair phone" }).click();
    await expect(phone.getByRole("alert")).toContainText("Type the four words first.");
    await phone.getByLabel("The four words").fill((await wordsFor(server, false)).toUpperCase());
    await phone.getByRole("button", { name: "Pair phone" }).click();
    await expect(phone.locator("nav.tabs")).toBeVisible();
    expect(await listed()).toContain("Phone");
    await phone.close();
  });

  test("after the sign-out nothing of the session stays on the phone, and the way back asks for new words", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const phone = await context.newPage();
    await pairPhone(phone, server, await wordsFor(server, true), "Leaving for good");
    await lab.run("run-sign-out");
    await phone.getByRole("button", { name: "Chat" }).click();
    await phone.getByLabel("Message").fill("A draft that is nobody else's.");
    await phone.getByRole("button", { name: "Sign out" }).click();
    await phone.getByRole("button", { name: "Yes, sign out" }).click();
    await expect(phone.getByRole("heading", { name: "Pair this phone" })).toBeVisible();
    const kept = await phone.evaluate(async () => ({
      session: Object.entries(sessionStorage),
      local: Object.keys(localStorage),
      caches: await caches.keys(),
      databases: (await indexedDB.databases()).length,
      text: document.body.textContent,
    }));
    expect(kept.session).toEqual([]);
    expect(kept.local.filter((key) => key !== "phone.language")).toEqual([]);
    expect(kept.databases).toBe(0);
    expect(kept.text).not.toMatch(/demo|draft/);
    // The way back in the browser brings nothing of it either, and the server knows the session no more.
    await phone.reload();
    await expect(phone.getByRole("heading", { name: "Pair this phone" })).toBeVisible();
    expect(await phone.evaluate(async () => (await fetch("/api/v1/approvals")).status)).toBe(401);
    await phone.close();
  });
});

test.describe("the shell of the phone without a line", () => {
  let lab: Lab;
  let server: WebServer;
  /** The files of the page. A test puts a newer build in their place while the server runs, as an update does. */
  let files: Map<string, PageFile>;
  test.beforeAll(async () => {
    lab = await Lab.open();
    files = new Map(await readPage(PAGE_FOLDER));
    server = await lab.serve({ page: files });
  });
  test.afterAll(async () => {
    await closeServers();
    await lab.close();
  });

  /** The page at the address of this computer: a browser starts a worker only where it trusts the address, and no test certificate is trusted. */
  async function open(context: BrowserContext): Promise<Page> {
    await prefers(context, { language: "en" });
    const phone = await context.newPage();
    await phone.goto(`${server.origin}/m/`);
    await phone.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    await expect
      .poll(() => phone.evaluate(() => navigator.serviceWorker.controller !== null))
      .toBe(true);
    return phone;
  }

  test("opens and says that there is no line, and what it keeps has no answer of the server and no name of a project", async ({
    context,
  }) => {
    await lab.run("run-shell", "secret-project");
    const phone = await open(context);
    // stands in: a phone that is paired. The home listener alone pairs one, and there no browser trusts the certificate of the test.
    await phone.evaluate(() => sessionStorage.setItem("phone.token", "kept-from-before"));
    // The answers that the worker lets by are real ones, with the name of the project: a refusal would be kept by no worker.
    const answers = await phone.evaluate(
      async ({ header, code }) => {
        const session = await fetch("/api/v1/auth/session", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code }),
        });
        const token = (await session.json()).data.csrf_token;
        const found: { ok: boolean; text: string }[] = [];
        for (const path of ["sessions", "approvals", "runs"]) {
          const answer = await fetch(`/api/v1/${path}`, { headers: { [header]: token } });
          found.push({ ok: answer.ok, text: await answer.text() });
        }
        return found;
      },
      { header: CSRF_HEADER, code: server.code(ALL) },
    );
    expect(answers.map(({ ok }) => ok)).toEqual([true, true, true]);
    expect(answers.map(({ text }) => text).join()).toContain("secret-project");
    await context.clearCookies();
    await context.setOffline(true);
    await phone.reload();
    await expect(
      phone.getByRole("alert").filter({ hasText: "The server does not answer. Trying again." }),
    ).toBeVisible();
    await expect(phone.locator("nav.tabs")).toHaveCount(0);
    // The same page with something behind a question mark is the same page, and it is kept once.
    await phone.goto(`${server.origin}/m/?from=home`);
    await expect(phone.getByRole("alert")).toBeVisible();
    const kept = await phone.evaluate(async () => {
      const found: { path: string; text: string }[] = [];
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const request of await cache.keys())
          found.push({
            path: request.url.slice(location.origin.length),
            text: await ((await cache.match(request))?.text() ?? ""),
          });
      }
      return found;
    });
    expect(kept.map((one) => one.path).filter((path) => !path.startsWith("/m/"))).toEqual([]);
    expect(kept.map((one) => one.path).filter((path) => path.includes("?"))).toEqual([]);
    expect(kept.filter((one) => one.text.includes("secret-project"))).toEqual([]);
    await context.setOffline(false);
    // The line is back. The server does not know this phone, and the page says so instead of trying for ever.
    await expect(
      phone.getByText("This phone is no longer paired. Pair it again to go on."),
    ).toBeVisible();
    await phone.close();
  });

  test("a newer build takes the place of the old one, and the page that is open goes on and loses no word", async ({
    context,
  }) => {
    const phone = await open(context);
    const [before] = await phone.evaluate(() => caches.keys());
    await phone.getByLabel("Name of this phone").fill("Half a name");
    const change = (path: string, from: RegExp, to: string) => {
      const file = files.get(path);
      if (file === undefined) throw new Error(`the build has ${path}`);
      const bytes = Buffer.from(file.bytes.toString().replace(from, to));
      expect(bytes.equals(file.bytes), path).toBe(false);
      files.set(path, { ...file, bytes, etag: `"${path}-newer"` });
    };
    // stands in: the next build. Its worker has another version, and its page a mark.
    change("/m/sw.js", /phone-shell-[0-9a-f]+/, "phone-shell-newer");
    change("/m/index.html", /<html lang="en"/, '<html lang="en" data-build="newer"');
    await phone.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      await registration?.update();
    });
    await expect.poll(() => phone.evaluate(() => caches.keys())).toEqual(["phone-shell-newer"]);
    expect(before).not.toBe("phone-shell-newer");
    // The page that is open is not taken away under the fingers of the person.
    await expect(phone.getByLabel("Name of this phone")).toHaveValue("Half a name");
    await phone.reload();
    await expect(phone.locator("html")).toHaveAttribute("data-build", "newer");
    await context.setOffline(true);
    await phone.reload();
    await expect(phone.locator("html")).toHaveAttribute("data-build", "newer");
    await context.setOffline(false);
    await phone.close();
  });
});
