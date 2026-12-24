/** Builds the page once before all tests, so they always see the source as it is now. */
import { fileURLToPath } from "node:url";
import { build } from "vite";

export default async function buildPage(): Promise<void> {
  const configFile = fileURLToPath(new URL("../../vite.config.ts", import.meta.url));
  await build({ configFile, logLevel: "warn" });
}
