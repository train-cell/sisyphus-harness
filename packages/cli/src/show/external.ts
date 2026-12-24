/** What a person reads about one start of a program of somebody else (plan §8.6). What we have seen comes first, and then what it says itself. */
import type { Evidence } from "@harness/orchestrator";
import { visible } from "@harness/tools/text";
import type { Outside } from "../work/story.ts";
import { count, duration, type Look, wrapped } from "./look.ts";

const ENDS: Readonly<Record<string, string>> = {
  deadline: "was ended when its time was over",
  output_limit: "was ended, because it has written too much",
  signal: "has died",
  stopped: "was stopped",
};

/** One line for the person: what we have seen, and then what it says about itself. */
export function evidenceText(evidence: Evidence): string {
  const { worker, end, code, duration_ms, left_behind, reported_by_worker } = evidence;
  const changed = evidence.files.length + evidence.more_files;
  const how = ENDS[end] ?? `has ended with exit code ${code ?? "unknown"}`;
  const left =
    left_behind === 0
      ? ""
      : `, and ${count(left_behind, "process", "processes")} of it had to be ended`;
  const seen = `${worker} ${how} after ${duration(duration_ms)}${left}. It has changed ${count(changed, "file")}`;
  if (reported_by_worker === null) return `${seen}. It says nothing about what it has used`;
  const { input_tokens, output_tokens, cost_usd } = reported_by_worker;
  const said = [
    ...(input_tokens === null ? [] : [`${count(input_tokens, "token")} read`]),
    ...(output_tokens === null ? [] : [`${count(output_tokens, "token")} written`]),
    ...(cost_usd === null ? [] : [`$${cost_usd.toFixed(4)}`]),
  ];
  return `${seen}. It says: ${said.join(", ")}. Nobody has checked that`;
}

/** For the story of its run. */
export function outsideText({ worker, program, ended, problem }: Outside, look: Look): string {
  const line = (text: string) => wrapped(visible(text), look.width, "  ");
  const kept = (name: string, { evidence, bytes }: { evidence: string; bytes: number }) =>
    bytes === 0 ? [] : [look.quiet(line(`${name}: ${count(bytes, "byte")}, ${evidence}`))];
  return [
    look.strong("A program of somebody else"),
    line(program === null ? `${worker} was not started` : `${worker}, started from ${program}`),
    ...(ended === null ? [] : [line(evidenceText(ended))]),
    ...(ended?.files ?? []).map((file) => line(`- ${file}`)),
    ...(ended === null || ended.more_files === 0
      ? []
      : [line(`- and ${count(ended.more_files, "file")} more`)]),
    ...(problem === null ? [] : [look.warn(line(`it does not count, because ${problem}`))]),
    ...(ended === null
      ? []
      : [...kept("what it has written", ended.stdout), ...kept("its errors", ended.stderr)]),
  ].join("\n");
}
