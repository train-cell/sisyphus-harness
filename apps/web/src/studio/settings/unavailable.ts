import type { Capabilities } from "@harness/bff/wire";

/** Why a row of the table answers unavailable here, from the capability list of the server; null when it is offered. */
export function reasonOf(view: Capabilities, method: string, path: string): string | null {
  return (
    view.unavailable.find((line) => line.method === method && line.path === path)?.reason ?? null
  );
}
