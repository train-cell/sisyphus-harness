/**
 * The message that the person writes, typed or spoken, and the pictures that go along. It lives above the tabs, so a look at the approvals loses no word
 * of it. A message is sent once for each press: while it is on its way no button works, and when nobody knows whether it arrived the text stays,
 * and the same text to the same conversation keeps its command, so another press cannot begin a second run. While a run of the conversation is
 * open no other one begins, so the words go to that run.
 */
import type { GivenPicture } from "@harness/bff/wire";
import { useCallback, useRef, useState } from "react";
import { PICTURE_MS, type Pictures, usePictures } from "../run/putting.ts";
import { call, didNothing, isWithdrawn, newCommand, PhoneFailed } from "./api.ts";
import { useLive } from "./context.ts";

export interface Draft {
  readonly text: string;
  readonly setText: (text: string) => void;
  readonly pictures: Pictures;
  readonly isSending: boolean;
  readonly notice:
    | "chatSent"
    | "chatSteered"
    | "chatUnknown"
    | "chatRefused"
    | "pictureGone"
    | null;
  /** Counts the messages that this phone has sent, so the conversation is read again at once. */
  readonly sent: number;
  /** True when the server has taken it. */
  readonly send: (sessionId: string) => Promise<boolean>;
}

interface OnItsWay {
  /** The words, the pictures and the conversation. */
  readonly wish: string;
  readonly command: string;
  /** `steer`: to the run that is open. */
  readonly way: "messages" | "steer";
}

const isCode = (failure: unknown, code: string): boolean =>
  failure instanceof PhoneFailed && failure.code === code;

/** `talk`: the conversation that is open, whose model gets the pictures. */
export function useDraft(talk: string | undefined): Draft {
  const { withdrawn } = useLive();
  const [text, setTextState] = useState("");
  const [isSending, setSending] = useState(false);
  const [notice, setNotice] = useState<Draft["notice"]>(null);
  const [sent, setSent] = useState(0);
  // Counts a press at once, so a second press before the screen is drawn again sends nothing more.
  const inFlight = useRef(false);
  const pending = useRef<OnItsWay | null>(null);

  const setText = useCallback((next: string) => {
    setTextState(next);
    setNotice(null);
  }, []);

  const pictures = usePictures("message", async (picture) => {
    const body = { command_id: newCommand(), picture, ...(talk && { session_id: talk }) };
    try {
      return await call<GivenPicture>("POST", "/pictures", body, undefined, PICTURE_MS);
    } catch (failure) {
      if (isWithdrawn(failure)) withdrawn("signedOut");
      throw failure;
    }
  });

  async function send(sessionId: string): Promise<boolean> {
    const { ids } = pictures;
    const body = { text: text.trim(), ...(ids.length > 0 && { pictures: ids }) };
    if (inFlight.current || pictures.isMaking || (body.text === "" && ids.length === 0))
      return false;
    const wish = JSON.stringify([sessionId, body]);
    let now: OnItsWay =
      pending.current?.wish === wish
        ? pending.current
        : { wish, command: newCommand(), way: "messages" };
    const ask = (): Promise<unknown> => {
      pending.current = now;
      const at = `/sessions/${encodeURIComponent(sessionId)}/${now.way}`;
      return call("POST", at, { command_id: now.command, ...body });
    };
    inFlight.current = true;
    setSending(true);
    setNotice(null);
    try {
      try {
        await ask();
      } catch (failure) {
        if (!isCode(failure, "ERR_RUN_OPEN")) throw failure;
        now = { wish, command: newCommand(), way: "steer" };
        await ask();
      }
      pending.current = null;
      setTextState("");
      pictures.take(ids);
      setSent((count) => count + 1);
      setNotice(now.way === "steer" ? "chatSteered" : "chatSent");
      return true;
    } catch (failure) {
      if (isWithdrawn(failure)) {
        pending.current = null;
        withdrawn("signedOut");
      } else if (didNothing(failure)) {
        // Nothing was done, so the next press may use a new ID.
        pending.current = null;
        setNotice(isCode(failure, "ERR_PICTURE_GONE") ? "pictureGone" : "chatRefused");
      } else setNotice("chatUnknown");
      return false;
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  return { text, setText, pictures, isSending, notice, sent, send };
}
