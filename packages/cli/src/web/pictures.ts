/**
 * The pictures of the message fields (plan §14): the same maker and the same folder as for `/paste` in the terminal, and the same rule: a model of
 * which nobody has said what a picture costs gets none, and the person hears it before the message goes.
 */
import type { SitePictures } from "@harness/bff";
import { BRAND } from "@harness/protocol";
import { findModel, readModels } from "../models/settings.ts";

export function picturesOf(appHome: string): SitePictures {
  return {
    give: async (bytes, model) => {
      const { default: usual, providers } = await readModels(appHome);
      const isThere = model !== null && findModel(providers, model) !== null;
      const name = isThere ? model : usual;
      const chosen = name === null ? null : findModel(providers, name);
      if (chosen?.model.most_tokens_per_picture === null)
        return {
          refused: "ERR_PICTURE_UNSEEN",
          why: `${name} gets no pictures. When it can see, say what one costs there at most: ${BRAND.command} models add PROVIDER MODEL --picture TOKENS`,
        };
      const [{ keepPasted }, { ToolError }] = await Promise.all([
        import("../work/pasted.ts"),
        import("@harness/tools"),
      ]);
      try {
        // The maker has an end of its own.
        return await keepPasted(appHome, bytes, new AbortController().signal);
      } catch (error) {
        if (!(error instanceof ToolError)) throw error;
        return { refused: "ERR_PICTURE", why: error.message };
      }
    },
    marks: async (ids) => {
      const { readPasted, sentMarkOf } = await import("../work/pasted.ts");
      const found = await Promise.all(ids.map((id) => readPasted(appHome, id)));
      const marks = found.flatMap((picture, at) =>
        picture === null ? [] : [sentMarkOf(at + 1, { ...picture, id: ids[at] ?? "" })],
      );
      return marks.length === ids.length ? marks : null;
    },
  };
}
