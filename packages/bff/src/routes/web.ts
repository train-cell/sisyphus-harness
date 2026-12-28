/**
 * What the routes share: the session of a request, the envelopes, and the one way to register a route. A route is registered only
 * under its row of the table (`table.ts`), and the table decides who may call it, which body it reads and whether a change needs a
 * command ID and an expected revision. None of that is written again in a handler.
 */
import type { HttpBindings } from "@hono/node-server";
import type { Context, Hono } from "hono";
import { getCookie } from "hono/cookie";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { type BodyLimits, bodyOf, commandIn, type Fields, numberIn } from "../body.ts";
import type { Cleaner } from "../clean.ts";
import type { Commands } from "../commands.ts";
import { ApiError, apiErrorOf, badRequest } from "../errors.ts";
import type { InTurn } from "../in-turn.ts";
import { BODY_MS, LARGE_BODY_MS, LIMITS, type Limits } from "../limits.ts";
import type { Metrics } from "../metrics.ts";
import { reasonOf, stillPaired } from "../paired.ts";
import type { Pairings } from "../pairing.ts";
import { failureForPhone } from "../phone-view.ts";
import type { Ports } from "../ports.ts";
import { isSame, type KernelLine, type Session, type Sessions } from "../sessions.ts";
import type { FollowRequest } from "../stream/follow.ts";
import type { Places } from "../stream/places.ts";
import { type Entry, keyOf, type Method, missingOf, TABLE } from "../table.ts";
import { API_VERSION, CSRF_HEADER, type Envelope } from "../wire.ts";

export interface Server {
  /** What the command gave, and whether this server has an address on the home network. */
  readonly ports: Ports & { readonly hasHome: boolean };
  /** The connection of the system principal, or null when the command gave none. The routes that need it are unavailable then. */
  readonly system: KernelLine | null;
  /** Takes the stored secrets out of everything that this server says. */
  readonly cleaner: Cleaner;
  readonly sessions: Sessions;
  readonly commands: Commands;
  /** Whoever turns away mode on here does it alone: a phone leaves a mode that is on as it is, and has to look first. */
  readonly awayTurns: InTurn;
  readonly places: Places;
  /** The name of the cookie. It has the port in it, because browsers send a cookie to every port of a host. */
  readonly cookie: () => string;
  readonly now: () => number;
  /** Hears that somebody has signed in, for the terminal. */
  readonly onSignIn: () => void;
  readonly follow?: Pick<FollowRequest, "limits" | "pauseMs">;
  readonly aliveMs?: number;
  /** The keys of the routes that were registered. Checked against the table once the app is built. */
  readonly registered: Set<string>;
  /** The listener is the home-network one: it serves the mobile routes of the table, and no other route. */
  readonly home: boolean;
  /** The address on the home network, once its listener is open. Null without one. */
  readonly homeOrigin: () => string | null;
  /** Whether the cookie is for HTTPS only, which is the home-network listener. */
  readonly secure: boolean;
  readonly pairings: Pairings;
  readonly limits: Limits;
  readonly metrics: Metrics;
}

interface Around {
  Bindings: HttpBindings;
  Variables: { cleaner: Cleaner };
}
export type App = Hono<Around>;
export type Request = Context<Around>;

/** What a change says, after the body is read and checked against the table. A read has no command and no revision. */
export interface Input {
  readonly fields: Fields;
  readonly commandId: string;
  /** The revision that the page saw. Null when the route does not take one. */
  readonly expected: number | null;
}

/** What the writer does otherwise for one answer. Each use says why. */
export interface Writing {
  /** Members with something that this program has made for this reader and shows on purpose, such as the token of the page. */
  readonly asIs?: readonly string[];
  /** All of it is words of this program, the same for everybody. Nobody has to look at them, so they come without a kernel, too. */
  readonly isOwn?: boolean;
  /** The data say whether something is hidden in them (`redacted`): for a text that the page could send back. */
  readonly tells?: boolean;
}

/** The answers that were written here. A route gives no other one. */
const written = new WeakSet<Response>();
export function asWritten(response: Response): Response {
  written.add(response);
  return response;
}

/**
 * The one writer of the answers: the success envelope, without the stored secrets (plan Appendix B). `revision` is the number that a change of the
 * answer is compared with, or null.
 */
export async function answer<T>(
  c: Request,
  data: T,
  status: ContentfulStatusCode = 200,
  revision: number | null = null,
  { asIs = [], isOwn = false, tells = false }: Writing = {},
): Promise<Response> {
  const clean = isOwn
    ? { value: data, isChanged: false }
    : await c.get("cleaner").value(data, new Set(asIs));
  const shown = tells ? { ...clean.value, redacted: clean.isChanged } : clean.value;
  const envelope: Envelope<T> = { v: API_VERSION, ok: true, data: shown, revision };
  return asWritten(c.json(envelope, status));
}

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

export function shownBy(c: Request, { sessions, cookie, home }: Server): Shown {
  const session = sessions.find(getCookie(c, cookie()), home ? "device" : "local");
  const token = c.req.header(CSRF_HEADER) ?? "";
  return { session, isPage: session !== null && isSame(token, session.csrf) };
}

type Handler = (c: Request, session: Session, input: Input) => Promise<Response>;

/** An answer that did not go through the writer could show a secret. That is a mistake of the program, and nobody gets the answer. */
function checked(response: Response, entry: Entry): Response {
  if (written.has(response)) return response;
  throw new Error(`${keyOf(entry)} has an answer that nobody has cleaned: give it with answer()`);
}

/** The row of the table for a route. A route that is not in the table is a mistake of the program, and it is said at once. */
export function entryOf(method: Method, path: string): Entry {
  const found = TABLE.find((entry) => entry.method === method && entry.path === path);
  if (found === undefined) throw new Error(`the table has no row for ${method} ${path}`);
  return found;
}

/**
 * Whether a listener serves a row. The home-network listener serves the mobile rows only, and the local one everything but the way in for
 * a device. Any other path answers not found, so a listener does not even say that a route exists.
 */
export const servedHere = (server: Server, entry: Entry): boolean =>
  server.home ? entry.mobile : !entry.homeOnly;

/** The words behind the question mark: each at most once, and none that the row does not name. */
function wordsAreKnown(c: Request, entry: Entry): void {
  const names = [...new URL(c.req.url).searchParams.keys()];
  if (new Set(names).size === names.length && names.every((name) => entry.query.includes(name)))
    return;
  throw badRequest(
    entry.query.length === 0
      ? "this address takes no words behind the question mark"
      : `behind the question mark this address knows ${entry.query.join(", ")}, each once`,
  );
}

/** Reads the body as the row says it has to be. A change without a command ID or without its revision is refused here. */
async function inputOf(c: Request, entry: Entry, limits: BodyLimits): Promise<Input> {
  const reads = entry.method !== "GET" && (entry.body.length > 0 || entry.command);
  const fields = reads ? await bodyOf(c.req.raw, entry.body, limits) : {};
  if (!entry.command) return { fields, commandId: "", expected: null };
  const commandId = commandIn(fields);
  const expected = entry.revision ? numberIn(fields, "expected_revision") : null;
  return { fields, commandId, expected };
}

/**
 * Who may call a route, before its body is read: a session, the token of the page for a change, and for a local route a session that
 * was started at this computer. A device session may use only what its row allows.
 */
function admit(c: Request, server: Server, entry: Entry): Session {
  const { session, isPage } = shownBy(c, server);
  // A window without the token has to sign in, like one without a session.
  if (session === null || (entry.method === "GET" && !isPage))
    throw new ApiError(401, "ERR_SESSION", "sign in first");
  if (!isPage) throw new ApiError(403, "ERR_CSRF", "the token of the page is missing or wrong");
  if (entry.who === "local" && session.kind !== "local")
    throw new ApiError(403, "ERR_NOT_HERE", "this is done at the computer, not from a device");
  // A device has the mobile routes and no other, so a route of the person at this computer stays out of its reach.
  if (session.kind === "device" && !entry.mobile)
    throw new ApiError(403, "ERR_NOT_FOR_DEVICE", "a paired device has the mobile routes only");
  // A session for some projects sees and changes only what its projects own. A row of the whole person is refused here for
  // every such session, so no handler has to remember it; a row of the projects checks each project in its own handler.
  if (session.grant.projects !== null && entry.scope === "person")
    throw new ApiError(
      403,
      "ERR_NOT_FOR_PROJECT",
      "this session is for some projects only; this belongs to the whole person",
    );
  return session;
}

/** A route behind a session. The body is read and checked against the row before the handler runs. */
export function route(
  app: App,
  server: Server,
  method: Method,
  path: string,
  handle: Handler,
): void {
  const entry = entryOf(method, path);
  if (entry.who === "public")
    throw new Error(`${keyOf(entry)} is public: register it with openRoute`);
  if (!servedHere(server, entry)) return;
  // A route that needs a port the server does not have answers unavailable, with the same session rule as a built one.
  const because = missingOf(entry, server.ports);
  if (because !== null) {
    unavailable(app, server, entry, because);
    return;
  }
  server.registered.add(keyOf(entry));
  app.on(method, path, async (c) => {
    const session = admit(c, server, entry);
    server.limits.ask(session);
    try {
      await stillPaired(server.sessions, session);
    } catch (error) {
      throw await asShown(server, error, session.device !== null);
    }
    wordsAreKnown(c, entry);
    const input = await inputOf(c, entry, limitsOf(server, session, entry));
    try {
      return checked(await handle(c, session, input), entry);
    } catch (error) {
      const reason = await reasonOf(server.sessions, session, error);
      const clean = await server.cleaner.failure(reason);
      throw session.device === null ? clean : failureForPhone(reason, clean);
    }
  });
}

/**
 * Our own refusals have our own words, and give the kernel no work. Any other is cleaned: that of a kernel that cannot start names a folder,
 * and a phone gets none of its words.
 */
async function asShown(server: Server, error: unknown, isPhone: boolean): Promise<ApiError> {
  if (error instanceof ApiError) return error;
  const clean = await server.cleaner.failure(error);
  return isPhone ? failureForPhone(error, clean) : clean;
}

/** The body limits of a session: a device sends less. A row with a larger body of its own also gets more time for it. */
const limitsOf = (server: Server, session: Session, { bodyBytes }: Entry): BodyLimits =>
  bodyBytes === undefined
    ? { most: server.limits.bodyBytes(session), ms: BODY_MS }
    : { most: bodyBytes, ms: LARGE_BODY_MS };

/** A route that needs no session. The row says so, and it is the only kind that the page may reach without one. */
export function openRoute(
  app: App,
  server: Server,
  method: Method,
  path: string,
  handle: (c: Request, input: Input) => Promise<Response>,
): void {
  const entry = entryOf(method, path);
  if (entry.who !== "public") throw new Error(`${keyOf(entry)} is not public`);
  if (!servedHere(server, entry)) return;
  const because = missingOf(entry, server.ports);
  if (because !== null) {
    unavailable(app, server, entry, because);
    return;
  }
  server.registered.add(keyOf(entry));
  // No session has sent it, so it gets the smallest body that a device may send.
  app.on(method, path, async (c) => {
    wordsAreKnown(c, entry);
    const input = await inputOf(c, entry, { most: LIMITS.device.bodyBytes, ms: BODY_MS });
    try {
      return checked(await handle(c, input), entry);
    } catch (error) {
      throw await asShown(server, error, server.home);
    }
  });
}

/** A route of the table whose kernel method is missing: it says so, with the same session rule as the built route. */
export function unavailable(
  app: App,
  server: Server,
  entry: Entry,
  because: string | null = entry.missing,
): void {
  if (because === null) throw new Error(`${keyOf(entry)} is built, not unavailable`);
  if (!servedHere(server, entry)) return;
  const reason = because;
  if (entry.who === "public") {
    server.registered.add(keyOf(entry));
    app.on(entry.method, entry.path, () => {
      throw new ApiError(501, "ERR_UNAVAILABLE", reason);
    });
    return;
  }
  // The reason is given before the body is read: a change that cannot be done has nothing to check first.
  server.registered.add(keyOf(entry));
  app.on(entry.method, entry.path, (c) => {
    admit(c, server, entry);
    throw new ApiError(501, "ERR_UNAVAILABLE", reason);
  });
}

/** Every row of the table that is built must have a route, and every route must have a row. Checked once, when the server starts. */
export function checkCoverage(server: Server): void {
  const built = TABLE.filter(
    (entry) => servedHere(server, entry) && missingOf(entry, server.ports) === null,
  ).map(keyOf);
  const left = built.filter((key) => !server.registered.has(key));
  if (left.length > 0)
    throw new Error(`the table names routes that have no handler: ${left.join(", ")}`);
}
