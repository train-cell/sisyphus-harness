/** Content of others, shown in a frame of its own (plan H13 "Trust in previews"). What it may do stands in `preview/document.ts`. */
import { textIn } from "../body.ts";
import { badRequest, notFound } from "../errors.ts";
import { type Page, programIn } from "../page.ts";
import { documentOf } from "../preview/document.ts";
import { PREVIEW_PATH, type Previews } from "../preview/previews.ts";
import type { Session } from "../sessions.ts";
import { type FrameWish, type NewPreview, PREVIEW_KINDS, PREVIEW_LETTERS } from "../wire.ts";
import { pictureIn } from "./files.ts";
import { type App, answer, type Input, openRoute, route, type Server, shownBy } from "./web.ts";

export function previewRoutes(app: App, server: Server, page: Page, previews: Previews): void {
  route(app, server, "POST", "/api/v1/files/preview", async (c, session, input) => {
    const wish = await wishIn(input, server, session);
    const document = documentOf(wish, (name) => programIn(page, name));
    return answer(c, { path: previews.put(session.id, document) } satisfies NewPreview, 201);
  });

  // A frame is a page that the browser opens, so it sends the cookie and no token.
  openRoute(app, server, "GET", `${PREVIEW_PATH}:id`, (c) => {
    const { session } = shownBy(c, server);
    const found = session && previews.take(c.req.param("id") ?? "", session.id);
    if (!found) throw notFound();
    return c.html(found.body, 200, found.rules);
  });
}

async function wishIn({ fields }: Input, server: Server, session: Session): Promise<FrameWish> {
  const { theme, language } = fields;
  if (theme !== "dark" && theme !== "light") throw badRequest("theme has to be dark or light");
  if (language !== "en" && language !== "el") throw badRequest("language has to be en or el");
  if (fields.kind === "picture") {
    const run = fields.run === undefined ? undefined : textIn(fields, "run", 128);
    const path = textIn(fields, "path", 4_096);
    const text = await pictureIn(server, session, run, path);
    return { kind: "picture", text, name: path, theme, language };
  }
  const kind = PREVIEW_KINDS.find((one) => one === fields.kind);
  if (kind === undefined)
    throw badRequest(`kind has to be one of: ${[...PREVIEW_KINDS, "picture"].join(", ")}`);
  return { kind, text: textIn(fields, "text", PREVIEW_LETTERS), theme, language };
}
