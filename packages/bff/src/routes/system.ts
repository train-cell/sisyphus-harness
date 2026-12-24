/** How the server is, and the routes that it does not have. */
import { getCookie } from "hono/cookie";
import { ApiError, apiErrorOf } from "../errors.ts";
import { read } from "../kernel.ts";
import type { Session } from "../sessions.ts";
import { API, API_VERSION, type Health, type HealthInside } from "../wire.ts";
import { MISSING } from "./catalog.ts";
import { type App, answer, route, type Server } from "./web.ts";

export function systemRoutes(app: App, server: Server): void {
  app.get(`${API}/health`, async (c) => {
    const health: Health = { status: "ok", api: API_VERSION };
    const session = server.sessions.find(getCookie(c, server.cookie()));
    if (session === null) return answer(c, health);
    const unavailable = MISSING.map(({ method, path }) => `${method} ${API}${path}`);
    return answer<HealthInside>(c, { ...health, kernel: await kernelOf(session), unavailable });
  });
  for (const { method, path } of MISSING)
    route(app, server, method, path, () => {
      throw new ApiError(501, "ERR_UNAVAILABLE", "this part is not built yet");
    });
}

async function kernelOf(session: Session): Promise<HealthInside["kernel"]> {
  try {
    await read(session.kernel, (kernel) => kernel.call("kernel.ping", {}));
    return { status: "ok", version: (await session.kernel.client()).serverVersion };
  } catch (error) {
    return { status: "unavailable", code: apiErrorOf(error).code };
  }
}
