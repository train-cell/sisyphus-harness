/** The commands that runs have left at work in the background (plan H12): the newest first, each with how it stands and the run that began it. */
import type { JobView } from "@harness/bff/wire";
import { useRead } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import { useFormat } from "../../ui/format.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { CommandLine, LinkButton, State } from "../../ui/parts.tsx";
import { exposed } from "../../ui/text.ts";
import { useSettingsWords } from "./words.ts";

const LOOK_MS = 5_000;

export function Background() {
  const words = useSettingsWords().background;
  const { command } = useSigned();
  const found = useRead<{ jobs: readonly JobView[] }>("/jobs", { every: LOOK_MS });
  return (
    <Loaded found={found}>
      {({ jobs }) =>
        jobs.length === 0 ? (
          <Empty sign="dot" title={words.none} />
        ) : (
          <div className="space-y-3">
            <ul className="space-y-3">
              {jobs.map((job) => (
                <JobLine key={job.job_id} job={job} />
              ))}
            </ul>
            <p className="text-secondary">{words.read}</p>
            <CommandLine>{`${command} jobs`}</CommandLine>
          </div>
        )
      }
    </Loaded>
  );
}

function JobLine({ job }: { job: JobView }) {
  const words = useSettingsWords().background;
  const format = useFormat();
  const isGood = job.end === "exited" && job.code === 0;
  const stands =
    job.state === "ended"
      ? (words.ends[job.end ?? ""] ?? exposed(job.end ?? ""))
      : words.states[job.state];
  return (
    <li className="space-y-2 rounded-md border border-subtle p-3">
      <p className="break-all font-mono text-sm">{exposed(job.title)}</p>
      <State
        sign={job.state === "running" ? "dot" : isGood ? "check" : "warn"}
        tone={job.state === "running" ? "warn" : isGood ? "good" : "quiet"}
        isAtWork={job.state === "running"}
      >
        {stands}
        {job.code !== null && `, ${words.code(String(job.code))}`}
      </State>
      <p className="text-sm text-secondary">
        {`${words.began(format.time(job.started_at))}. ${words.printed(format.bytes(job.printed_bytes))}.`}
      </p>
      <LinkButton isSmall look="quiet" to={`/runs/${encodeURIComponent(job.run_id)}`}>
        {words.run}
      </LinkButton>
    </li>
  );
}
