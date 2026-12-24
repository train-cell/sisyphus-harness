/**
 * The guide and the code must not drift apart (plan §19.3). Every route literal in the server source must be named in the guide,
 * every switch must be named with its default, and the guide must say which parts are still open.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const guide = readFileSync(join(ROOT, "docs", "guides", "GATEWAYS.md"), "utf8");
const source = (file: string) =>
  readFileSync(join(ROOT, "packages", "gateways", "src", file), "utf8");

describe("the gateways guide", () => {
  it("names every endpoint the local API serves", () => {
    const routes = [...source("openai/server.ts").matchAll(/path === "(\/v1\/[a-z/]+)"/g)].map(
      (m) => m[1],
    );
    expect(routes.length).toBeGreaterThan(0);
    for (const route of routes) expect(guide).toContain(`\`${route}\``);
  });

  it("names the webhook route and the two loopback addresses", () => {
    expect(guide).toContain("`/hooks/<name>`");
    expect(guide).toContain("`127.0.0.1`");
    expect(guide).toContain("`::1`");
  });

  it("names each switch and says it is off by default", () => {
    expect(guide).toMatch(/off by default/);
    for (const start of ["startWebhooks", "startLocalApi"]) {
      expect(
        source(start === "startWebhooks" ? "webhooks/receiver.ts" : "openai/server.ts"),
      ).toContain(`export async function ${start}`);
      expect(guide).toContain(`\`${start}\``);
    }
  });

  it("says which parts are open, and does not claim the chat run works", () => {
    expect(guide).toContain("**Open.**");
    expect(guide).toContain("501 not_implemented");
    expect(guide).toMatch(/Chat completions/);
  });
});
