/** `/report`: the whole report stands on the screen, and one key writes it (plan §15, H13). */
import { visible } from "@harness/tools";
import { reportFile, reportOf } from "../doctor/report.ts";
import { ownFolder, previewOf, writeNew } from "../doctor/write.ts";
import type { Desk } from "./desk.ts";

export async function writeReport(desk: Desk, [run]: readonly string[]): Promise<void> {
  const { kernel, env } = desk;
  const target = reportFile(kernel.appHome, new Date());
  const { signal } = new AbortController();
  const named = run ?? desk.view.runId ?? undefined;
  const bundle = await reportOf({ env, kernel, signal, asksServers: false, run: named });
  const rows = [
    { name: "file", text: target },
    { name: "sent", text: "nowhere" },
  ];
  const yes = await desk.ask(
    {
      ...{ runId: target, title: "Write this report?", rows: () => rows, change: null },
      text: visible(previewOf(target, bundle, "The report")),
    },
    signal,
  );
  if (yes !== true) return desk.say("nothing was written");
  ownFolder(target);
  const bytes = writeNew(target, target, bundle.text);
  desk.view.note(`written: ${target} (${bytes} bytes). It was sent nowhere`, "good");
}
