/**
 * `/screenshot` (plan §13 function 6, H15 `whatsapp.allow_screenshots`): a picture of this program's own page, never of the screen of the
 * computer. It is off until the owner allows it at the computer, private parts are hidden in it, and it goes to the owner's own chat and to no
 * other place, whatever the message says. This program holds the picture in memory only: no outbox, no file and no log has it. The library writes
 * it encrypted into a temporary file while it sends it.
 */
import { BRAND } from "@harness/protocol";
import { REPLY_PREFIX } from "../core/echo.ts";
import { GatewayError } from "../core/errors.ts";
import type { GatewayEvent } from "../core/gateway.ts";
import type { ChannelTransport, DeliveryResult } from "../core/types.ts";
import { type Language, say } from "./words.ts";

export interface Picture {
  readonly bytes: Uint8Array;
  readonly mimetype: "image/png" | "image/jpeg";
}

/** Whoever takes the picture: the program that has the browser. */
export interface ScreenPort {
  /** The owner's word at the computer, read at each request. So it counts at once when the owner takes it back. */
  readonly isAllowed: () => boolean;
  /** Throws ERR_NO_BROWSER when nothing here can draw a page. */
  readonly take: (language: Exclude<Language, "both">) => Promise<Picture>;
}

export interface PictureTransport extends ChannelTransport {
  sendPicture(
    channel: string,
    chatId: string,
    key: string,
    picture: Picture,
    caption: string,
  ): Promise<DeliveryResult>;
}

const canPicture = (transport: ChannelTransport): transport is PictureTransport =>
  typeof (transport as { sendPicture?: unknown }).sendPicture === "function";

export interface ScreenRequest {
  readonly screen: ScreenPort | undefined;
  readonly transport: ChannelTransport;
  readonly channel: string;
  /** The one chat that gets a picture. */
  readonly ownerChat: string;
  /** The same message has the same key, so a copy of it brings no second picture. */
  readonly key: string;
  readonly note: (event: GatewayEvent) => void;
}

/** Takes the picture and sends it, and says what came of it. */
export async function screenText(request: ScreenRequest, language: Language): Promise<string> {
  const { screen, transport, channel, ownerChat, key, note } = request;
  const off = () =>
    say("screenshot_off", language, {
      command: `${BRAND.command} gateway whatsapp allow-screenshots`,
    });
  if (screen === undefined || !screen.isAllowed()) return off();
  if (!canPicture(transport)) return say("screenshot_failed", language);
  // After a stop in the middle the message comes again. A channel that cannot tell gets the picture once more, and that does no harm.
  if ((await transport.lookup(key)) === "present") return say("screenshot_sent", language);
  let picture: Picture;
  try {
    picture = await screen.take(language === "en" ? "en" : "el");
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "ERR_SCREEN";
    note({ what: "answer_failed", code, detail: "the picture of the page was not taken" });
    const isMissing = error instanceof GatewayError && error.code === "ERR_NO_BROWSER";
    return say(isMissing ? "screenshot_no_browser" : "screenshot_failed", language);
  }
  // It takes some seconds to draw. The owner may have taken the word back meanwhile.
  if (!screen.isAllowed()) return off();
  const caption = `${REPLY_PREFIX}${say("screenshot_caption", language)}`;
  const sent = await transport.sendPicture(channel, ownerChat, key, picture, caption);
  if (sent === "delivered") return say("screenshot_sent", language);
  if (sent === "uncertain") return say("screenshot_unsure", language);
  return say("screenshot_failed", language);
}
