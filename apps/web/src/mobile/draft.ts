/**
 * The message that the person writes, typed or spoken. It lives above the tabs, so a look at the approvals loses no word of it. A message is
 * sent once for each press: while it is on its way no button works, and when nobody knows whether it arrived the text stays, and the same
 * text to the same conversation keeps its command, so another press cannot begin a second run.
 */
import { useCallback, useRef, useState } from "react";
import { call, isWithdrawn, newCommand, PhoneFailed } from "./api.ts";
import { useLive } from "./context.ts";

export interface Draft {
  readonly text: string;
  readonly setText: (text: string) => void;
  readonly isSending: boolean;
  readonly notice: "chatSent" | "chatUnknown" | "chatRefused" | null;
  /** Counts the messages that this phone has sent, so the conversation is read again at once. */
  readonly sent: number;
  /** True when the server has taken it. */
  readonly send: (sessionId: string) => Promise<boolean>;
}

interface OnItsWay {
  readonly text: string;
  readonly sessionId: string;
  readonly command: string;
}

export function useDraft(): Draft {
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

  async function send(sessionId: string): Promise<boolean> {
    const body = text.trim();
    if (inFlight.current || body === "") return false;
    const before = pending.current;
    const isSame = before?.text === body && before.sessionId === sessionId;
    const command = isSame ? before.command : newCommand();
    pending.current = { text: body, sessionId, command };
    inFlight.current = true;
    setSending(true);
    setNotice(null);
    try {
      await call("POST", `/sessions/${encodeURIComponent(sessionId)}/messages`, {
        command_id: command,
        text: body,
      });
      pending.current = null;
      setTextState("");
      setSent((count) => count + 1);
      setNotice("chatSent");
      return true;
    } catch (failure) {
      if (isWithdrawn(failure)) {
        pending.current = null;
        withdrawn("signedOut");
      } else if (failure instanceof PhoneFailed && failure.retry !== "after_reconcile") {
        // The server answered and said no: nothing was done, so the next press may use a new ID.
        pending.current = null;
        setNotice("chatRefused");
      } else setNotice("chatUnknown");
      return false;
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  return { text, setText, isSending, notice, sent, send };
}
