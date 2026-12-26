/**
 * The diagnosis (plan §14, H13 "Settings"): what the doctor finds on this computer. The page reads it and changes nothing. Each check
 * says its state; its name and state are shown in both languages by its ID. The reason and the next step are shown in the words of the page
 * under their key where the page has them; a sentence with values (a version, a path, a size) is the doctor's own English, as it says it.
 */
import type { SiteDoctor } from "@harness/bff/wire";
import { useRead, useReadAgain } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { useFormat } from "../../ui/format.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, Notice, State } from "../../ui/parts.tsx";
import { exposed, exposedName } from "../../ui/text.ts";
import { useSettingsWords } from "./words.ts";

/** An answer older than this says so, and offers to be read again. */
const OLD_MS = 5 * 60_000;

const SIGN = { ok: "check", limited: "ask", missing: "warn" } as const;
const TONE = { ok: "good", limited: "warn", missing: "bad" } as const;

export default function Diagnosis(_: PageProps) {
  const words = useSettingsWords();
  const format = useFormat();
  const found = useRead<SiteDoctor>("/doctor");
  const readAgain = useReadAgain();
  const { diagnosis } = words;
  // The words of the page under the key of a sentence; a sentence without words is the server's own, as it says it.
  const sentence = (key: string | undefined, english: string): string =>
    (key === undefined ? undefined : diagnosis.sentences[key]) ?? exposed(english);
  return (
    <Page title={diagnosis.title} about={diagnosis.about}>
      <Loaded found={found}>
        {(report) => {
          const at = found.dataUpdatedAt;
          const isOld = Date.now() - at > OLD_MS;
          const when = format.time(new Date(at).toISOString());
          return (
            <Part
              title={diagnosis.checks}
              about={report.is_ready ? diagnosis.ready : diagnosis.notReady}
            >
              <p className="flex flex-wrap items-center gap-3">
                <span className="text-secondary">{diagnosis.answered(when)}</span>
                <Button isSmall onClick={() => void readAgain(["/doctor"])}>
                  {diagnosis.again}
                </Button>
              </p>
              {isOld && <Notice tone="warn" sign="ask" title={diagnosis.old(when)} />}
              {report.checks.length === 0 ? (
                <p className="text-secondary">{diagnosis.none}</p>
              ) : (
                <ul className="space-y-3">
                  {report.checks.map((check) => (
                    <li key={check.id} className="space-y-2 rounded-md border border-subtle p-3">
                      <p className="font-semibold">
                        {diagnosis.names[check.id] ?? exposedName(check.name)}
                      </p>
                      <p>
                        <State sign={SIGN[check.state]} tone={TONE[check.state]}>
                          {diagnosis.states[check.state]}
                        </State>
                      </p>
                      <p>{sentence(check.key, check.says)}</p>
                      {check.next !== undefined && (
                        <p className="text-secondary">
                          <span className="font-semibold">{diagnosis.next}:</span>{" "}
                          {sentence(check.next_key, check.next)}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Part>
          );
        }}
      </Loaded>
    </Page>
  );
}
