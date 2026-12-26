/**
 * Profiles (plan §14, H9, J2): the settings that each model runs with and how well each one was measured. A profile counts as verified
 * only when a run has measured it, and its age is shown beside it. The page only reads: a profile is written by a measure, not here.
 */
import type { ContractTypes } from "@harness/protocol";
import type { PageProps } from "../../app/page-entry.ts";
import { useFormat } from "../../ui/format.ts";
import { Empty, Loaded } from "../../ui/loaded.tsx";
import { Page } from "../../ui/page.tsx";
import { Button } from "../../ui/parts.tsx";
import { Table } from "../../ui/table.tsx";
import { exposedName } from "../../ui/text.ts";
import { useEveryPage } from "./every-page.ts";
import { useSettingsWords } from "./words.ts";

type Profile = ContractTypes["ModelProfile"];

export default function Profiles(_: PageProps) {
  const words = useSettingsWords();
  const format = useFormat();
  const found = useEveryPage<Profile>("/profiles");
  const stateOf = (status: Profile["status"]) =>
    status === "verified"
      ? words.profiles.verified
      : status === "retired"
        ? words.profiles.retired
        : words.profiles.unverified;
  return (
    <Page title={words.profiles.title} about={words.profiles.about}>
      <Loaded found={found}>
        {(profiles) =>
          profiles.length === 0 ? (
            <Empty sign="dot" title={words.profiles.none}>
              <p>{words.profiles.noneAbout}</p>
            </Empty>
          ) : (
            <div className="space-y-4">
              <Table
                caption={words.profiles.title}
                keyOf={(profile) => profile.profile_id}
                rows={profiles}
                columns={[
                  {
                    name: words.profiles.model,
                    show: (profile) => (
                      <code className="break-all">{exposedName(profile.model_id)}</code>
                    ),
                  },
                  { name: words.profiles.status, show: (profile) => stateOf(profile.status) },
                  {
                    name: words.profiles.evidence,
                    show: (profile) =>
                      profile.evidence_run_id === undefined
                        ? words.profiles.noEvidence
                        : exposedName(profile.evidence_run_id),
                  },
                  { name: words.profiles.age, show: (profile) => format.time(profile.updated_at) },
                  {
                    name: words.profiles.tools,
                    isNumber: true,
                    show: (profile) => String(profile.settings.direct_tools.length),
                  },
                ]}
              />
              {found.isMore && (
                <Button isBusy={found.isReadingMore} onClick={found.more}>
                  {words.profiles.more}
                </Button>
              )}
            </div>
          )
        }
      </Loaded>
    </Page>
  );
}
