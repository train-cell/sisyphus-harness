/**
 * What a person has set up on this computer: the doctor, the skills, the senders of webhooks, the servers of MCP tools and the policies of
 * the context (plan Appendix C). The command line does all of it, and its functions come through the `site` port, so the page and the
 * terminal do the same thing. Each row belongs to the whole person, so a session for some projects is refused in the router.
 */
import { createHash } from "node:crypto";
import { boolOptionalIn, textIn } from "../body.ts";
import { ApiError, badRequest } from "../errors.ts";
import type { Site, SkillChange } from "../ports.ts";
import { NEEDS } from "../table.ts";
import { type App, answer, route, type Server } from "./web.ts";

const LONGEST_NAME = 64;
const LONGEST_SECRET = 1_024;
/** The ID of a skill, as the curator names it. */
const SKILL = /^skill\.[A-Za-z0-9][A-Za-z0-9_-]{0,120}$/;
const CHANGES: readonly SkillChange[] = ["pin", "unpin", "archive", "restore"];

export function setupRoutes(app: App, server: Server): void {
  route(app, server, "GET", "/api/v1/doctor", async (c) => answer(c, await of(server, "doctor")()));

  route(app, server, "GET", "/api/v1/voice", async (c) => {
    const found = await of(server, "voiceStatus")();
    if (found.kind === "unavailable") throw new ApiError(503, "ERR_UNAVAILABLE", found.reason);
    return answer(c, found.value);
  });

  route(app, server, "GET", "/api/v1/skills", async (c) => {
    const found = await of(server, "skills")();
    if (found.kind === "unavailable") throw new ApiError(503, "ERR_UNAVAILABLE", found.reason);
    return answer(c, found.value);
  });

  for (const change of CHANGES)
    route(app, server, "POST", `/api/v1/skills/:id/${change}`, async (c, session, input) => {
      const skill = c.req.param("id") ?? "";
      if (!SKILL.test(skill)) throw badRequest("a skill is named as in the list: skill.NAME");
      const act = of(server, "changeSkill");
      const done = await server.commands.once(
        session,
        input.commandId,
        { act: `skill-${change}`, skill },
        "asks",
        () => act(skill, change),
      );
      return answer(c, done);
    });

  route(app, server, "GET", "/api/v1/webhooks", async (c) =>
    answer(c, { items: await of(server, "senders")() }),
  );

  route(app, server, "POST", "/api/v1/webhooks", async (c, session, input) => {
    const name = textIn(input.fields, "name", LONGEST_NAME);
    const event = textIn(input.fields, "event", LONGEST_NAME);
    const isGiven = input.fields.secret !== undefined;
    const secret = isGiven ? textIn(input.fields, "secret", LONGEST_SECRET) : null;
    const replaces = boolOptionalIn(input.fields, "replaces") ?? false;
    const add = of(server, "addSender");
    const secret_sha256 =
      secret === null ? null : createHash("sha256").update(secret).digest("hex");
    // The command is kept with the digest of the secret and never with the secret. A second try after an unknown end would make another one.
    const made = await server.commands.once(
      session,
      input.commandId,
      { act: "sender-add", name, event, secret_sha256, replaces },
      "stays",
      () => add({ name, event, secret, replaces }),
    );
    // A secret that was made here is shown this once, to whoever has to give it to the sender.
    return answer(c, made, 201, null, { asIs: ["value"] });
  });

  route(app, server, "DELETE", "/api/v1/webhooks", async (c, session, input) => {
    const name = textIn(input.fields, "name", LONGEST_NAME);
    const drop = of(server, "dropSender");
    const id = input.commandId;
    await server.commands.once(session, id, { act: "sender-drop", name }, "asks", () => drop(name));
    return answer(c, { items: await of(server, "senders")() });
  });

  route(app, server, "GET", "/api/v1/mcp", async (c) =>
    answer(c, await of(server, "toolServers")()),
  );

  route(app, server, "GET", "/api/v1/network", async (c) => {
    const { rows } = await of(server, "network")();
    // Whether phones can come in is known only here: the address was given with the command of this server.
    const hasHome = server.ports.hasHome;
    return answer(c, {
      rows: rows.map((row) => (row.id === "home_network" ? { ...row, on_now: hasHome } : row)),
    });
  });

  route(app, server, "GET", "/api/v1/storage", async (c) =>
    answer(c, await of(server, "storage")()),
  );

  route(app, server, "POST", "/api/v1/mcp", async (c, session, input) => {
    const name = textIn(input.fields, "name", LONGEST_NAME);
    const { settings } = input.fields;
    if (settings === null || typeof settings !== "object" || Array.isArray(settings))
      throw badRequest("settings has to be an object, as MCP programs share it");
    const replaces = boolOptionalIn(input.fields, "replaces") ?? false;
    const add = of(server, "addToolServer");
    await server.commands.once(
      session,
      input.commandId,
      { act: "tool-server-add", name, settings, replaces },
      "asks",
      async () => {
        const { servers } = replaces ? await of(server, "toolServers")() : { servers: [] };
        const now = servers.filter((one) => one.from === "own" && one.name === name);
        await server.cleaner.mayReplace(now, settings);
        return add({ name, settings, replaces });
      },
    );
    return answer(c, await of(server, "toolServers")(), 201);
  });

  route(app, server, "DELETE", "/api/v1/mcp", async (c, session, input) => {
    const name = textIn(input.fields, "name", LONGEST_NAME);
    const drop = of(server, "dropToolServer");
    const id = input.commandId;
    const content = { act: "tool-server-drop", name };
    await server.commands.once(session, id, content, "asks", () => drop(name));
    return answer(c, await of(server, "toolServers")());
  });

  route(app, server, "GET", "/api/v1/context-policies", async (c) =>
    answer(c, await of(server, "contextPolicies")()),
  );
}

/** One function of the port. A command that gives a port without it says so in the answer. */
export function of<Name extends keyof Site>(server: Server, name: Name): NonNullable<Site[Name]> {
  const found = server.ports.site?.[name];
  if (found === undefined || found === null) throw new ApiError(501, "ERR_UNAVAILABLE", NEEDS.site);
  return found;
}
