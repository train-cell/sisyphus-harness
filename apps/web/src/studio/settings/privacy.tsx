/**
 * Privacy (plan §16.3, H13): what may send something out of this computer, as the server says it. A fresh profile sends nothing on its own;
 * this page shows the switches that decide it, the addresses that a model provider or a tool server is given, and what is not on the
 * server yet. It changes nothing: the switches are on the overview page, and the key of a provider is named here, never shown.
 */
import type { ModelsView, SiteToolServers } from "@harness/bff/wire";
import type { MethodResults } from "@harness/protocol";
import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Fact, Facts, LinkButton, Notice } from "../../ui/parts.tsx";
import { exposed, exposedName } from "../../ui/text.ts";
import { useSettingsWords } from "./words.ts";

type Switches = MethodResults["guards.killswitch_status"];
type AutoPromote = Switches["autopromote"];

export default function Privacy(_: PageProps) {
  const words = useSettingsWords();
  const switches = useRead<Switches>("/killswitch");
  const promote = useRead<AutoPromote>("/autopromote");
  const models = useRead<ModelsView>("/providers");
  const tools = useRead<SiteToolServers>("/mcp");
  return (
    <Page title={words.privacy.title} about={words.privacy.about}>
      <Part title={words.privacy.switches.title} about={words.privacy.switches.about}>
        {/* One reading for the three switches: the list waits for both, so no fact says that it is loading. */}
        <Loaded found={switches}>
          {(kill) => (
            <Loaded found={promote}>
              {(auto) => (
                <Facts>
                  <Fact name={words.privacy.switches.evolution}>
                    {kill.evolution_enabled ? words.privacy.allowed : words.privacy.notAllowed}
                  </Fact>
                  <Fact name={words.privacy.switches.growth}>
                    {kill.growth_enabled ? words.privacy.allowed : words.privacy.notAllowed}
                  </Fact>
                  <Fact name={words.privacy.switches.promote}>
                    {auto.switched_on ? words.privacy.allowed : words.privacy.notAllowed}
                  </Fact>
                </Facts>
              )}
            </Loaded>
          )}
        </Loaded>
        <div>
          <LinkButton to="/settings" isSmall>
            {words.privacy.switches.change}
          </LinkButton>
        </div>
      </Part>

      <Part title={words.privacy.providers.title} about={words.privacy.providers.about}>
        <Loaded found={models}>
          {(view) =>
            view.providers.length === 0 ? (
              <p className="text-secondary">{words.privacy.providers.none}</p>
            ) : (
              <ul aria-label={words.privacy.providers.title} className="space-y-3">
                {view.providers.map((one) => (
                  <li key={one.id} className="rounded-md border border-subtle p-3">
                    <p className="font-semibold">{exposedName(one.id)}</p>
                    <Facts>
                      <Fact name={words.privacy.providers.address}>
                        <span className="break-all">{exposed(one.base_url)}</span>
                      </Fact>
                      <Fact name={words.privacy.providers.dialect}>{one.dialect}</Fact>
                      <Fact name={words.privacy.providers.key}>
                        {one.key === null
                          ? words.privacy.providers.noKey
                          : one.key.is_set
                            ? words.privacy.providers.keySet(exposedName(one.key.name))
                            : words.privacy.providers.keyNotSet(exposedName(one.key.name))}
                      </Fact>
                    </Facts>
                  </li>
                ))}
              </ul>
            )
          }
        </Loaded>
      </Part>

      <Part title={words.privacy.tools.title} about={words.privacy.tools.about}>
        <Loaded found={tools}>
          {(view) =>
            view.servers.length === 0 ? (
              <p className="text-secondary">{words.privacy.tools.none}</p>
            ) : (
              <ul aria-label={words.privacy.tools.title} className="space-y-3">
                {view.servers.map((one) => (
                  <li
                    key={`${one.from}-${one.name}`}
                    className="rounded-md border border-subtle p-3"
                  >
                    <p className="font-semibold">{exposedName(one.name)}</p>
                    <Facts>
                      <Fact name={words.privacy.tools.kind}>
                        {words.privacy.tools.kinds[one.kind]}
                      </Fact>
                      <Fact name={words.privacy.tools.runs}>
                        <span className="break-all">{exposed(one.runs)}</span>
                      </Fact>
                    </Facts>
                  </li>
                ))}
              </ul>
            )
          }
        </Loaded>
      </Part>

      <Part title={words.privacy.missing.title} about={words.privacy.missing.about}>
        <Notice tone="quiet" sign="skip" title={words.privacy.missing.notOnServer} />
        <ul className="list-disc space-y-1 pl-5">
          {words.privacy.missing.items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </Part>
    </Page>
  );
}
