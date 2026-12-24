/** The points at which a test can end a program of the gateway, and the settings that such a program needs. */
import { defineFaultPoint } from "@harness/testkit";

export const POINTS: Readonly<Record<string, string>> = {
  "gateway.receive.before-keep": "a message came, and nothing of it is written yet",
  "gateway.receive.after-keep": "the message is written down, and the channel does not know it yet",
  "gateway.answer.before-reply": "the answer is made, and it is not in the outbox yet",
  "gateway.answer.before-close": "the answer is in the outbox, and its message still waits",
  "gateway.send.before-lookup": "a reply is read, and nothing has been asked of the channel yet",
  "gateway.send.before-send": "the attempt is written down, and the part is not sent yet",
  "gateway.send.after-send": "the channel has answered a send, and the answer is not written yet",
  "gateway.send.before-ack": "every part is at the channel, and the reply is not closed yet",
  "webhook.take.after-start": "the jobs of a webhook are asked for, and its row still waits",
  "gateway.send.after-ack":
    "the reply is closed, and what was known about its parts is still there",
};

export function definePoints(): void {
  for (const [name, description] of Object.entries(POINTS)) defineFaultPoint(name, description);
}

export function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
}
