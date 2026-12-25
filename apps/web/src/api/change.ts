/**
 * How a page changes something (plan H13 "Review flow"). Nothing is shown as done before the server has said it. The same wish has the same
 * number, so a second try after a lost answer does it once. After every answer, also after none, the page reads how things stand.
 */
import { useCallback, useRef, useState } from "react";
import { change, isSignedOut, isUncertain, newCommand } from "./client.ts";
import { useReadAgain } from "./read.ts";
import { useOver } from "./session.ts";

export type Sent<T> =
  | { readonly at: "open" }
  | { readonly at: "sending" }
  /** Nobody knows whether it was done. The same wish can be sent again. */
  | { readonly at: "uncertain" }
  | { readonly at: "refused"; readonly error: unknown }
  | { readonly at: "done"; readonly answer: T };

export interface Change<Body extends object, T> {
  readonly state: Sent<T>;
  /** Whether it was done, for whoever wants to go on after it. */
  readonly send: (body: Body) => Promise<boolean>;
  readonly reset: () => void;
}

interface Wish<T> {
  readonly method: "POST" | "PUT" | "DELETE";
  readonly path: string;
  /** What is different after it: the addresses that the page reads again. */
  readonly touches: readonly string[];
  readonly within?: number;
  /** For whoever goes somewhere with the answer. */
  readonly onDone?: (answer: T) => void;
}

export function useChange<Body extends object = object, T = unknown>({
  method,
  path,
  touches,
  within,
  onDone,
}: Wish<T>): Change<Body, T> {
  const [state, setState] = useState<Sent<T>>({ at: "open" });
  const isSending = useRef(false);
  const command = useRef({ wish: "", id: "" });
  const readAgain = useReadAgain();
  const [over, setOver] = useState<unknown>(null);
  useOver(over);

  const send = async (body: Body): Promise<boolean> => {
    if (isSending.current) return false;
    isSending.current = true;
    setState({ at: "sending" });
    const wish = JSON.stringify([method, path, body]);
    if (command.current.wish !== wish) command.current = { wish, id: newCommand() };
    let next: Sent<T>;
    try {
      const whole = { command_id: command.current.id, ...body };
      const asked = within === undefined ? {} : { within };
      next = { at: "done", answer: await change<T>(method, path, whole, asked) };
    } catch (error) {
      if (isSignedOut(error)) setOver(error);
      next = isUncertain(error) ? { at: "uncertain" } : { at: "refused", error };
    }
    // What was answered is over: the next wish is a new one, also when it has the same words.
    if (next.at !== "uncertain") command.current = { wish: "", id: "" };
    try {
      await readAgain(touches);
    } finally {
      isSending.current = false;
      setState(next);
    }
    if (next.at === "done") onDone?.(next.answer);
    return next.at === "done";
  };
  const reset = useCallback(() => setState({ at: "open" }), []);
  return { state, send, reset };
}
