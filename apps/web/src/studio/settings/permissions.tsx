/**
 * What counts from one task to the next (plan §6.1, §6.2): the permission rules of the person, and what they have said about their project
 * folders. The page shows it and changes nothing. Each entry has the line that takes it back.
 */
import type { SiteFolder, SitePermissions, SiteRule } from "@harness/bff/wire";
import { useRead } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { FolderAsk } from "../../run/folder-ask.tsx";
import { useFormat } from "../../ui/format.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { CommandLine, Fact, Facts, State } from "../../ui/parts.tsx";
import { exposed, exposedName } from "../../ui/text.ts";
import { useSettingsWords } from "./words.ts";

export default function Permissions(_: PageProps) {
  const { permissions: words } = useSettingsWords();
  const found = useRead<SitePermissions>("/permissions");
  return (
    <Page title={words.title} about={words.about}>
      <Loaded found={found}>
        {({ rules, folders }) => (
          <>
            <Part title={words.rules}>
              {rules.length === 0 ? (
                <p className="text-secondary">{words.noRules}</p>
              ) : (
                <ul className="space-y-3">
                  {rules.map((rule) => (
                    <Rule key={rule.id} rule={rule} />
                  ))}
                </ul>
              )}
            </Part>
            <FolderAsk isAlways />
            <Part title={words.folders}>
              {folders.length === 0 ? (
                <p className="text-secondary">{words.noFolders}</p>
              ) : (
                <ul className="space-y-3">
                  {folders.map((folder) => (
                    <Folder key={folder.root} folder={folder} />
                  ))}
                </ul>
              )}
            </Part>
          </>
        )}
      </Loaded>
    </Page>
  );
}

const SIGNS = { allow: ["check", "good"], ask: ["ask", "warn"], deny: ["cross", "bad"] } as const;

function Rule({ rule }: { rule: SiteRule }) {
  const { permissions: words } = useSettingsWords();
  const { command } = useSigned();
  const [sign, tone] = SIGNS[rule.decision as keyof typeof SIGNS] ?? (["dot", "quiet"] as const);
  return (
    <li className="space-y-3 rounded-md border border-subtle p-3">
      <p className="font-semibold wrap-anywhere">{exposedName(rule.id)}</p>
      <p>
        <State sign={sign} tone={tone}>
          {words.decisions[rule.decision] ?? exposedName(rule.decision)}
        </State>
      </p>
      {/* The file has one language. What it says of a yes is said here in the language of the page. */}
      <p className="wrap-anywhere">
        {rule.said_on === null ? exposed(rule.reason) : words.saidOn(rule.said_on)}
      </p>
      {rule.is_always ? (
        <div className="space-y-2">
          <p className="text-secondary">{words.takeBack}</p>
          <CommandLine>{`${command} rules withdraw ${rule.id}`}</CommandLine>
        </div>
      ) : (
        <p className="text-secondary">{words.byHand}</p>
      )}
    </li>
  );
}

function Folder({ folder }: { folder: SiteFolder }) {
  const { permissions: words } = useSettingsWords();
  const { command } = useSigned();
  const format = useFormat();
  const isYes = folder.answer === "yes";
  return (
    <li className="space-y-3 rounded-md border border-subtle p-3">
      <p className="font-mono text-sm font-semibold wrap-anywhere">{exposedName(folder.root)}</p>
      <p>
        <State sign={isYes ? "check" : "cross"} tone={isYes ? "good" : "quiet"}>
          {words.answers[folder.answer]}
        </State>{" "}
        <span className="text-sm text-secondary">{format.time(folder.decided_at)}</span>
      </p>
      <Facts>
        {folder.starts.map((act) => (
          <Fact
            key={`${act.kind} ${act.file} ${act.name}`}
            name={act.kind === "tests" ? words.tests : words.server(exposedName(act.name))}
          >
            <span className="block font-mono text-sm wrap-anywhere whitespace-pre-wrap">
              {exposed(act.kind === "tests" ? [act.name, act.what].join("\n").trim() : act.what)}
            </span>
            {!act.is_same && (
              <State sign="warn" tone="warn">
                {words.changed}
              </State>
            )}
          </Fact>
        ))}
      </Facts>
      <div className="space-y-2">
        <p className="text-secondary">{words.takeBack}</p>
        <CommandLine>{`${command} folders withdraw ${quoted(folder.root)}`}</CommandLine>
      </div>
    </li>
  );
}

/** For a shell. A name with a space in it would else be two. */
const quoted = (path: string): string =>
  /^[\p{L}\p{N}_./-]+$/u.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`;
