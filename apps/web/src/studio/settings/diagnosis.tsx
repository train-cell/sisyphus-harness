/**
 * The diagnosis (plan §14, H13 "Settings"): what the doctor finds on this computer. The page reads it and changes nothing.
 */
import type { SiteDoctor } from "@harness/bff/wire";
import { useRead, useReadAgain } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { useFormat } from "../../ui/format.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, Notice } from "../../ui/parts.tsx";
import { FindingLine } from "./finding.tsx";
import { useSettingsWords } from "./words.ts";

/** An answer older than this says so, and offers to be read again. */
const OLD_MS = 5 * 60_000;

export default function Diagnosis(_: PageProps) {
  const words = useSettingsWords();
  const format = useFormat();
  const found = useRead<SiteDoctor>("/doctor");
  const readAgain = useReadAgain();
  const { diagnosis } = words;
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
              <ul className="space-y-3">
                {report.checks.map((check) => (
                  <FindingLine key={check.id} check={check} />
                ))}
              </ul>
            </Part>
          );
        }}
      </Loaded>
    </Page>
  );
}
