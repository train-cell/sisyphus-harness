/** Signing in with the code of the terminal, the session itself, and tickets for a WebSocket. */
import { deleteCookie, setCookie } from "hono/cookie";
import { textIn } from "../body.ts";
import { SESSION_SECONDS, type Session } from "../sessions.ts";
import type { NewSession, NewTicket, SessionView } from "../wire.ts";
import { actsNow } from "./acting.ts";
import { type App, answer, openRoute, type Request, route, type Server } from "./web.ts";

/** What this program says of itself in the view of a session. */
const OWN = ["expires_at", "command"];

export function authRoutes(app: App, server: Server): void {
  const { ports, sessions } = server;
  const view = async (session: Session): Promise<SessionView> => {
    const project = ports.begin === null ? null : ports.project;
    return {
      expires_at: new Date(session.expiresAt).toISOString(),
      project: project && { ...project, branch: await project.branch() },
      command: ports.command,
      phone: session.device === null ? null : { acts: await actsNow(server, session) },
    };
  };

  // The only change without a session. The guard has seen that it comes from the page itself.
  openRoute(app, server, "POST", "/api/v1/auth/session", async (c, { fields }) => {
    const code = textIn(fields, "code", 64);
    const { key, session } = sessions.begin(code);
    setCookie(c, server.cookie(), key, {
      httpOnly: true,
      sameSite: "Strict",
      path: "/api/v1",
      maxAge: SESSION_SECONDS,
      secure: server.secure,
    });
    server.onSignIn();
    try {
      const signedIn: NewSession = { ...(await view(session)), csrf_token: session.csrf };
      return await answer(c, signedIn, 201, null, { asIs: ["csrf_token", ...OWN] });
    } catch (error) {
      // Without this answer nobody has the token of the page, so the session is of no use to anybody.
      sessions.end(session);
      throw error;
    }
  });
  route(app, server, "GET", "/api/v1/auth/session", async (c, session) =>
    answer(c, await view(session), 200, null, { asIs: OWN }),
  );
  route(app, server, "DELETE", "/api/v1/auth/session", (c, session) => {
    sessions.end(session);
    deleteCookie(c, server.cookie(), { path: "/api/v1", secure: server.secure });
    return answer(c, null);
  });
  route(app, server, "POST", "/api/v1/auth/ws-ticket", (c: Request, session) =>
    answer(c, { ticket: sessions.ticket(session) } satisfies NewTicket, 201, null, {
      asIs: ["ticket"],
    }),
  );
}
