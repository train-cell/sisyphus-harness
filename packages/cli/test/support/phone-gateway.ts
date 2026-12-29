/**
 * A gateway of the phone that runs as a process of its own, so that a test can kill it while a run works (plan §13, function 1, R1). It is
 * the WhatsApp channel with the phone task, started as the program starts it: the kernel and the channel are the ones that the test has
 * given it, and nothing in it is replaced.
 */
import { writeFileSync } from "node:fs";
import { SimClock } from "@harness/cron";
import { answerWithTask, startWhatsapp } from "@harness/gateways/whatsapp";
import { playedTransport } from "../../../gateways/test/support/played-transport.ts";
import { phoneTasks } from "../../src/gateway/phone-task.ts";
import { KernelDoor } from "../../src/kernel.ts";
import { projectId } from "../../src/work/project.ts";

interface Config {
  readonly url: string;
  readonly account: string;
  readonly ownerChat: string;
  readonly rules: Record<string, unknown>;
  readonly root: string;
  readonly words: readonly string[];
  /** Written when the gateway is ready to take messages. */
  readonly ready: string;
}

const config = JSON.parse(process.env.PHONE_GATEWAY_CONFIG ?? "{}") as Config;
const system = await new KernelDoor(process.env as Record<string, string>).system();
await startWhatsapp({
  kernel: system,
  appHome: process.env.APP_HOME ?? "",
  env: { APP_GATEWAY_MODE: "mock" },
  clock: new SimClock("2026-12-25T07:00:00Z"),
  url: config.url,
  transport: playedTransport(config.url),
  account: config.account,
  ownerChat: config.ownerChat,
  rules: config.rules,
  answer: answerWithTask(
    phoneTasks({
      io: { env: process.env as Record<string, string>, interrupted: new AbortController().signal },
      system,
      projects: async () => [{ project_id: projectId(config.root), root: config.root }],
      words: config.words,
      localOnly: false,
      closing: new AbortController().signal,
    }),
  ),
  projects: async () => [{ project_id: projectId(config.root), name: "harness" }],
  note: () => undefined,
  pauseMs: 20,
});
writeFileSync(config.ready, "ready");
// The gateway runs until it is killed.
await new Promise(() => undefined);
