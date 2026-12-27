/** How the server is, and which routes of the table it has (plan Appendix C: "Expose only available capabilities and mark the rest unavailable"). */
import { apiErrorOf } from "../errors.ts";
import { read } from "../kernel.ts";
import type { Session } from "../sessions.ts";
import { type Entry, missingOf, TABLE } from "../table.ts";
import { API_VERSION, type Capabilities, type Health, type HealthInside } from "../wire.ts";
import { type App, answer, asWritten, openRoute, route, type Server, shownBy } from "./web.ts";

export function systemRoutes(app: App, server: Server): void {
  // Loopback only: the local listener serves it, and the home-network listener does not (its row is not mobile). No name, path or text.
  openRoute(app, server, "GET", "/metrics", async (c) => {
    c.header("Cache-Control", "no-store");
    const type = "text/plain; version=0.0.4; charset=utf-8";
    const recorded = (await server.ports.recorded?.()) ?? null;
    const numbers = server.metrics.render(server.places.count, recorded);
    return asWritten(c.body(numbers, 200, { "Content-Type": type }));
  });
  // The numbers that this computer has recorded of its runs and changes (plan §15), read only. A number that nobody has measured is null,
  // and the analytics page shows it as "not measured", never as 0.
  route(app, server, "GET", "/api/v1/record-numbers", async (c) =>
    answer(c, { recorded: (await server.ports.recorded?.()) ?? null }),
  );
  openRoute(app, server, "GET", "/api/v1/health", async (c) => {
    const health: Health = { status: "ok", api: API_VERSION };
    const { session, isPage } = shownBy(c, server);
    if (session === null || !isPage) return answer(c, health, 200, null, { isOwn: true });
    // A row that a phone does not have is not there for it, and nothing says that it exists.
    const unavailable = TABLE.filter(
      (entry) => (!server.home || entry.mobile) && missingOf(entry, server.ports) !== null,
    ).map((entry) => `${entry.method} ${entry.path}`);
    const inside: HealthInside = { ...health, kernel: await kernelOf(session), unavailable };
    // The words of the table and of the program. A kernel that does not answer is what this answer is for.
    return answer(c, inside, 200, null, { isOwn: true });
  });
  route(app, server, "GET", "/api/v1/capabilities", (c) =>
    answer(c, capabilitiesOf(server), 200, null, { isOwn: true }),
  );
}

/** Which routes answer and which do not. The same rows that make the routes make this list. */
export function capabilitiesOf(server: Pick<Server, "ports">): Capabilities {
  const shown = ({ method, path, group, who, mobile, via }: Entry) => ({
    method,
    path,
    group,
    who,
    mobile,
    via,
  });
  return {
    api: API_VERSION,
    available: TABLE.filter((entry) => missingOf(entry, server.ports) === null).map(shown),
    unavailable: TABLE.flatMap((entry) => {
      const reason = missingOf(entry, server.ports);
      return reason === null ? [] : [{ ...shown(entry), reason }];
    }),
    commands: server.ports.commands ?? [],
  };
}

async function kernelOf(session: Session): Promise<HealthInside["kernel"]> {
  try {
    await read(session.kernel, (kernel) => kernel.call("kernel.ping", {}));
    return { status: "ok", version: (await session.kernel.client()).serverVersion };
  } catch (error) {
    return { status: "unavailable", code: apiErrorOf(error).code };
  }
}
