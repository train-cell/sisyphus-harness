/**
 * Hooks (plan §12, H9, §14): the small programs that look at each step of a run. The page shows which are there, at which step each one
 * runs, and in what state. It starts none of them and approves none: approving and withdrawing stay with the terminal.
 */
import type { SiteHook, SiteHooks } from "@harness/bff/wire";
import { useRead } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { CommandLine, Fact, Facts, Notice, State } from "../../ui/parts.tsx";
import { exposed, exposedName } from "../../ui/text.ts";
import { useSettingsWords } from "./words.ts";

const SIGN = { off: "dot", ready: "check", blocked: "ask", broken: "warn" } as const;
const TONE = { off: "quiet", ready: "good", blocked: "warn", broken: "bad" } as const;

export default function Hooks(_: PageProps) {
  const words = useSettingsWords();
  const found = useRead<SiteHooks>("/hooks");
  return (
    <Page title={words.hooks.title} about={words.hooks.about}>
      <Loaded found={found}>
        {(view) => (
          <>
            <Part title={words.hooks.switch}>
              <Facts>
                <Fact name={words.hooks.switch}>
                  {view.is_on ? words.hooks.on : words.hooks.off}
                </Fact>
                <Fact name={words.common.defaultLabel}>{words.hooks.defaultText}</Fact>
                <Fact name={words.common.costLabel}>{words.hooks.cost}</Fact>
                <Fact name={words.common.backLabel}>{words.hooks.back}</Fact>
              </Facts>
            </Part>
            <Part title={words.hooks.list}>
              {view.hooks.length === 0 ? (
                <p className="text-secondary">{words.hooks.none}</p>
              ) : (
                <ul className="space-y-3">
                  {view.hooks.map((hook) => (
                    <HookRow key={hook.hook_id} hook={hook} />
                  ))}
                </ul>
              )}
            </Part>
            <Part title={words.hooks.lately}>
              <Notice tone="quiet" sign="skip" title={words.hooks.latelyAbout} />
              <p className="text-secondary">{words.hooks.startsNone}</p>
            </Part>
          </>
        )}
      </Loaded>
    </Page>
  );
}

function HookRow({ hook }: { hook: SiteHook }) {
  const words = useSettingsWords();
  // The name of the program comes from the server, as every page that names a command does.
  const { command } = useSigned();
  const name = exposedName(hook.hook_id);
  return (
    <li className="space-y-3 rounded-md border border-subtle p-3">
      <p className="font-semibold">{name}</p>
      <p>
        <State sign={SIGN[hook.state]} tone={TONE[hook.state]}>
          {words.hooks.states[hook.state] ?? exposed(hook.state)}
        </State>
      </p>
      <Facts>
        <Fact name={words.hooks.runsAt}>
          {hook.event === null ? words.common.notSet : <code>{exposed(hook.event)}</code>}
        </Fact>
        <Fact name={words.hooks.kind}>
          {hook.security ? words.hooks.security : words.hooks.notSecurity}
        </Fact>
      </Facts>
      {hook.state === "blocked" && (
        <div className="space-y-2">
          <p>{words.hooks.approve}</p>
          <CommandLine>{`${command} hooks approve ${hook.hook_id}`}</CommandLine>
        </div>
      )}
      {hook.problem !== null && (
        <p>
          <span className="font-semibold">{words.hooks.problem}:</span> {exposed(hook.problem)}
        </p>
      )}
    </li>
  );
}
