/**
 * The page of a workshop inside of the process of the test: the server of the command `web` with everything that the command gives it, and
 * with a listener for the home network. That one is at 127.0.0.1, because the guard of the test run stops every connection to another
 * address, also to one of this computer.
 */
import { startWeb, type WebServer } from "@harness/bff";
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

export async function pageInside(shop: Workshop): Promise<PageInside> {
  const certificate = testCertificate();
  const io = { env: shop.env, interrupted: new AbortController().signal };
  const found = await projectAt(shop.root, shop.env);
  const site = siteOf(shop.at.home, { env: shop.env, root: found.ref.root });
  const home = { address: "127.0.0.1", port: 0, cert: certificate.cert, key: certificate.key };
  const server = await startWeb({ ports: portsOf(io, found, site), page: BUILT, port: 0, home });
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
