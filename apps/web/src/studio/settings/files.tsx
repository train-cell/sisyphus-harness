/**
 * Files (plan §14, H13): what the harness keeps under its own folder, with the size of each and what a person may delete, and the newest
 * copy of the ledger. The server counts it, bounded in time and in files, and never follows a link. Nothing here is changed or deleted. The
 * folders of the project are on their own page (M7.2), which this page links to.
 */
import type { SiteStorage } from "@harness/bff/wire";
import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { useFormat } from "../../ui/format.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { LinkButton, Notice } from "../../ui/parts.tsx";
import { exposedName } from "../../ui/text.ts";
import { useSettingsWords } from "./words.ts";

type Row = SiteStorage["rows"][number];

export default function Files(_: PageProps) {
  const words = useSettingsWords();
  const format = useFormat();
  const found = useRead<SiteStorage>("/storage");
  const sizeOf = (row: Row): string => {
    const size = format.bytes(row.bytes);
    const files = words.files.harness.filesOf(row.files);
    switch (row.state) {
      case "missing":
        return words.files.harness.missing;
      case "counted":
        return words.files.harness.counted(size, files);
      case "partly":
        return words.files.harness.partly(size, files);
      case "late":
        return words.files.harness.late;
    }
  };
  return (
    <Page title={words.files.title} about={words.files.about}>
      <Part title={words.files.harness.title} about={words.files.harness.about}>
        <Loaded found={found}>
          {(view) => (
            <div className="space-y-3">
              {!view.complete && (
                <Notice tone="quiet" sign="skip" title={words.files.harness.partial} />
              )}
              <ul aria-label={words.files.harness.title} className="space-y-3">
                {view.rows.map((row) => (
                  <li key={row.id} className="rounded-md border border-subtle p-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                      <span className="min-w-0 break-all font-semibold">{row.path}</span>
                      <span className="font-semibold">{words.files.harness.may[row.may]}</span>
                    </div>
                    <p>{words.files.harness.rows[row.id]}</p>
                    <p className="text-secondary">{sizeOf(row)}</p>
                  </li>
                ))}
              </ul>
              {view.others.length > 0 && (
                <div>
                  <p>{words.files.harness.others}</p>
                  <ul aria-label={words.files.harness.others} className="list-disc pl-5">
                    {view.others.map((path) => (
                      <li key={path} className="break-all">
                        {exposedName(path)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="space-y-1 border-t border-subtle pt-3">
                <p className="font-semibold">{words.files.harness.backup.title}</p>
                {view.backup === null ? (
                  <p className="text-secondary">{words.files.harness.backup.none}</p>
                ) : (
                  <>
                    <p className="break-all">{view.backup.path}</p>
                    <p className="text-secondary">
                      {words.files.harness.backup.taken(
                        format.time(new Date(view.backup.at_ms).toISOString()),
                      )}
                      {", "}
                      {format.bytes(view.backup.bytes)}
                    </p>
                  </>
                )}
                <p className="text-secondary">{words.files.harness.backup.about}</p>
              </div>
            </div>
          )}
        </Loaded>
      </Part>
      <Part title={words.files.project.title} about={words.files.project.about}>
        <LinkButton to="/work/files">{words.files.project.open}</LinkButton>
      </Part>
    </Page>
  );
}
