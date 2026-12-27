/** The WhatsApp plugin is a folder that can be removed (plan §13): the program loads it only for the one who asks for the channel. */
import { NotAvailable } from "../errors.ts";

/** What `load` gives, or one sentence for the person when this installation has no plugin. */
export async function withPlugin<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    const { code, message } = error as { code?: unknown; message?: unknown };
    if (code === "ERR_MODULE_NOT_FOUND" && String(message).includes("/whatsapp/index.ts"))
      throw new NotAvailable(
        "this installation has no WhatsApp plugin: its folder was removed. Everything else works without it",
      );
    throw error;
  }
}
