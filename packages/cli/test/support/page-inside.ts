/**
 * The page of a workshop inside of the process of the test: the server of the command `web` with everything that the command gives it, and
 * with a listener for the home network. That one is at 127.0.0.1, because the guard of the test run stops every connection to another
 * address, also to one of this computer.
 */
import { type Page, startWeb, type WebServer } from "@harness/bff";
import { type TestCertificate, testCertificate } from "../../../bff/test/support/home.ts";
import { ALL, Browser, BUILT } from "../../../bff/test/support/web.ts";
import { portsOf } from "../../src/web/ports.ts";
import { siteOf } from "../../src/web/site.ts";
import { projectAt } from "../../src/work/project.ts";
import type { Workshop } from "./workshop.ts";

export interface PageInside {
  readonly server: WebServer;
  readonly certificate: TestCertificate;
  /** The person at this computer. */
  readonly owner: Browser;
  close(): Promise<void>;
}

/** `page`: the built page, for a test in a real browser. `env`: more settings than the workshop has. */
export async function pageInside(
  shop: Workshop,
  { page = BUILT, env = {} }: { readonly page?: Page; readonly env?: Workshop["env"] } = {},
): Promise<PageInside> {
  const settings = { ...shop.env, ...env };
  const certificate = testCertificate();
  const io = { env: settings, interrupted: new AbortController().signal };
  const found = await projectAt(shop.root, settings);
  const site = siteOf(shop.at.home, { env: settings, root: found.ref.root });
  const home = { address: "127.0.0.1", port: 0, cert: certificate.cert, key: certificate.key };
  const server = await startWeb({ ports: portsOf(io, found, site), page, port: 0, home });
  return {
    server,
    certificate,
    owner: await Browser.signIn(server, ALL),
    close: async () => {
      await server.close();
      await site.close();
    },
  };
}
