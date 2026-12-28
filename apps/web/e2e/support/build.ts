/** Builds the page once before all tests, so they always see the source as it is now: the Studio, then the phone's page under /m. */
import { fileURLToPath } from "node:url";
import { build } from "vite";

export default async function buildPage(): Promise<void> {
  const configFile = fileURLToPath(new URL("../../vite.config.ts", import.meta.url));
  await build({ configFile, logLevel: "warn" });
  // The Studio's build empties its folder first, so the phone's page is built after it, into a folder of its own.
  await build({ configFile, mode: "phone", logLevel: "warn" });
}
