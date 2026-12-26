/** The first guide of the page: whether the person has seen it, and which model servers answer on this computer. */
import type { Site } from "../ports.ts";
import { siteFunction } from "./setup.ts";
import { type App, answer, route, type Server } from "./web.ts";

export function firstRoutes(app: App, server: Server): void {
  const of = <Name extends keyof Site>(name: Name) => siteFunction(server, name);

  route(app, server, "GET", "/api/v1/first-guide", async (c) =>
    answer(c, await of("firstGuide")()),
  );

  route(app, server, "POST", "/api/v1/first-guide", async (c, session, input) => {
    const see = of("seeFirstGuide");
    const content = { act: "first-guide" };
    return answer(c, await server.commands.once(session, input.commandId, content, "asks", see));
  });

  route(app, server, "GET", "/api/v1/providers/answering", async (c) =>
    answer(c, await of("answeringModels")()),
  );
}
