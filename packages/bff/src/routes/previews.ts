/** Content of others, shown in a frame of its own (plan H13 "Trust in previews"). What it may do stands in `preview/document.ts`. */
import { textIn } from "../body.ts";
import { badRequest, notFound } from "../errors.ts";
import { type Page, programIn } from "../page.ts";
import { documentOf } from "../preview/document.ts";
import { PREVIEW_PATH, type Previews } from "../preview/previews.ts";
import type { Session } from "../sessions.ts";
import { type FrameWish, type NewPreview, PREVIEW_KINDS, PREVIEW_LETTERS } from "../wire.ts";
import { keptPictureIn, pictureIn } from "./files.ts";
import {
  type App,
  answer,
  asWritten,
  type Input,
  openRoute,
  route,
  type Server,
  shownBy,
} from "./web.ts";

export function previewRoutes(app: App, server: Server, page: Page, previews: Previews): void {
  route(app, server, "POST", "/api/v1/files/preview", async (c, session, input) => {
    const wish = await wishIn(input, server, session);
    const document = documentOf(wish, (name) => programIn(page, name));
    const made: NewPreview = { path: previews.put(session.id, document) };
    return answer(c, made, 201, null, { asIs: ["path"] });
  });

  // A frame is a page that the browser opens, so it sends the cookie and no token.
  openRoute(app, server, "GET", `${PREVIEW_PATH}:id`, async (c) => {
    const { session } = shownBy(c, server);
    const found = session && previews.take(c.req.param("id") ?? "", session.id);
    if (!found) throw notFound();
    // The secrets went out of the text before the document was made.
    return asWritten(await c.html(found.body, 200, found.rules));
  });
}

async function wishIn({ fields }: Input, server: Server, session: Session): Promise<FrameWish> {
  const { theme, language } = fields;
  if (theme !== "dark" && theme !== "light") throw badRequest("theme has to be dark or light");
  if (language !== "en" && language !== "el") throw badRequest("language has to be en or el");
  if (fields.kind === "picture" && fields.sha256 !== undefined) {
    if (fields.path !== undefined) throw badRequest("a picture is a path or a sha256, not both");
    const sha256 = textIn(fields, "sha256", 128);
    const text = await keptPictureIn(server, session, textIn(fields, "run", 128), sha256);
    return { kind: "picture", text, name: null, theme, language };
  }
  if (fields.kind === "picture") {
    const run = fields.run === undefined ? undefined : textIn(fields, "run", 128);
    const path = textIn(fields, "path", 4_096);
    const text = await pictureIn(server, session, run, path);
    const { value: name } = await server.cleaner.value(path);
    return { kind: "picture", text, name, theme, language };
  }
  const kind = PREVIEW_KINDS.find((one) => one === fields.kind);
  if (kind === undefined)
    throw badRequest(`kind has to be one of: ${[...PREVIEW_KINDS, "picture"].join(", ")}`);
  const { value: text } = await server.cleaner.value(textIn(fields, "text", PREVIEW_LETTERS));
  return { kind, text, theme, language };
}
