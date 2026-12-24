/** What the routes share: the session of a request, the envelopes, and the two ways to register a route. */
import type { HttpBindings } from "@hono/node-server";
import type { Context, Hono } from "hono";
import { getCookie } from "hono/cookie";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Commands } from "../commands.ts";
import { ApiError, apiErrorOf } from "../errors.ts";
import type { Ports } from "../ports.ts";
import { isSame, type Session, type Sessions } from "../sessions.ts";
import type { FollowRequest } from "../stream/follow.ts";
import type { Places } from "../stream/places.ts";
import { API, API_VERSION, CSRF_HEADER, type Envelope } from "../wire.ts";
import type { Method } from "./catalog.ts";

export interface Server {
  readonly ports: Ports;
  readonly sessions: Sessions;
  readonly commands: Commands;
  readonly places: Places;
  /** The name of the cookie. It has the port in it, because browsers send a cookie to every port of a host. */
  readonly cookie: () => string;
  readonly now: () => number;
  /** Hears that somebody has signed in, for the terminal. */
  readonly onSignIn: () => void;
  readonly follow?: Pick<FollowRequest, "limits" | "pauseMs">;
  readonly aliveMs?: number;
}

export type App = Hono<{ Bindings: HttpBindings }>;
export type Request = Context<{ Bindings: HttpBindings }>;

export const answer = <T>(c: Request, data: T, status: ContentfulStatusCode = 200): Response =>
  c.json({ v: API_VERSION, ok: true, data } satisfies Envelope<T>, status);

export function refuse(c: Request, error: unknown): Response {
  const { code, message, retry, status } = apiErrorOf(error);
  const body: Envelope<never> = { v: API_VERSION, ok: false, error: { code, message, retry } };
  return c.json(body, status);
}

interface Shown {
  /** The session that the cookie names, or null. */
  readonly session: Session | null;
  /** Whether the token of the page came with it. A browser shows the cookie to every port of this address, but only the page has the token. */
  readonly isPage: boolean;
}

export function shownBy(c: Request, { sessions, cookie }: Server): Shown {
  const session = sessions.find(getCookie(c, cookie()));
  const token = c.req.header(CSRF_HEADER) ?? "";
  return { session, isPage: session !== null && isSame(token, session.csrf) };
}

type Handler = (c: Request, session: Session) => Response | Promise<Response>;

/** A route behind a session: the cookie and the token of the page together. With the cookie alone nothing is read and nothing is changed. */
export function route(
  app: App,
  server: Server,
  method: Method,
  path: string,
  handle: Handler,
): void {
  app.on(method, `${API}${path}`, (c) => {
    const { session, isPage } = shownBy(c, server);
    // A window without the token has to sign in, like one without a session.
    if (session === null || (method === "GET" && !isPage))
      throw new ApiError(401, "ERR_SESSION", "sign in first");
    if (!isPage) throw new ApiError(403, "ERR_CSRF", "the token of the page is missing or wrong");
    return handle(c, session);
  });
}
