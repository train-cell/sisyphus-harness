/**
 * Privacy (plan §16.3, H13): what may send something out of this computer, as the server says it. A fresh profile sends nothing on its own.
 * This page shows the switches, the table of what may use the network (one row for each part of the product, from the server), the eight
 * things that are off in a new profile, the addresses of the model providers and the tool servers. It changes nothing: the switches are
 * on the overview page, and the key of a provider is named here, never shown.
 */
import type { ModelsView, SiteNetwork, SiteNetworkRow, SiteToolServers } from "@harness/bff/wire";
import type { MethodResults } from "@harness/protocol";
import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Fact, Facts, LinkButton } from "../../ui/parts.tsx";
import { exposed, exposedName } from "../../ui/text.ts";
import { useSettingsWords } from "./words.ts";

type Switches = MethodResults["guards.killswitch_status"];
type AutoPromote = Switches["autopromote"];

/** The row of the steps of a run that go to a collector of the person: the only one with an address of its own. */
const COLLECTOR = "trace_export";

export default function Privacy(_: PageProps) {
  const words = useSettingsWords();
  const switches = useRead<Switches>("/killswitch");
  const promote = useRead<AutoPromote>("/autopromote");
  const models = useRead<ModelsView>("/providers");
  const tools = useRead<SiteToolServers>("/mcp");
  const network = useRead<SiteNetwork>("/network");
  /** What is on now and does not stay on this computer, by its name. */
  const leaving = ({ rows }: SiteNetwork): string => {
    const { noneOut, someOut, rows: names } = words.privacy.network;
    const out = rows.filter(({ on_now, reach }) => on_now === true && reach !== "this_computer");
    return out.length === 0
      ? noneOut
      : someOut(out.map(({ id }) => names[id]?.title ?? id).join(", "));
  };
  const nowOf = ({ id, on_now, host, default: usual }: SiteNetworkRow): string => {
    const { collector, defaults, no, yes } = words.privacy.network;
    if (id === COLLECTOR) return host === null ? no : collector.eachTime;
    if (on_now === null) return defaults[usual];
    return on_now ? yes : no;
  };
  /** The server sends no part of an address that does not count, so the page says only that there is one. */
  const addressOf = ({ host, on_now }: SiteNetworkRow): string => {
    const { broken, none } = words.privacy.network.collector;
    if (host !== null) return exposed(host);
    return on_now === false ? none : broken;
  };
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
                          : [one.key, ...one.more_keys]
                              .map(({ name, is_set }) =>
                                is_set
                                  ? words.privacy.providers.keySet(exposedName(name))
                                  : words.privacy.providers.keyNotSet(exposedName(name)),
                              )
                              .join(" · ")}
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

      <Part title={words.privacy.network.title} about={words.privacy.network.about}>
        <Loaded found={network}>
          {(view) => (
            <div className="space-y-3">
              <p className="font-medium">{leaving(view)}</p>
              <ul aria-label={words.privacy.network.title} className="space-y-3">
                {view.rows.map((one) => {
                  const text = words.privacy.network.rows[one.id];
                  return (
                    <li key={one.id} className="rounded-md border border-subtle p-3">
                      <p className="font-semibold">{text?.title ?? exposedName(one.id)}</p>
                      <Facts>
                        <Fact name={words.privacy.network.columns.reaches}>
                          {words.privacy.network.reach[one.reach]}
                        </Fact>
                        <Fact name={words.privacy.network.columns.sends}>{text?.sends ?? ""}</Fact>
                        <Fact name={words.privacy.network.columns.fresh}>
                          {words.privacy.network.defaults[one.default]}
                        </Fact>
                        <Fact name={words.privacy.network.onNow}>{nowOf(one)}</Fact>
                        {one.id === COLLECTOR && (
                          <Fact name={words.privacy.network.collector.isSet}>
                            <span className="break-all">{addressOf(one)}</span>
                          </Fact>
                        )}
                        {one.setting !== null && (
                          <Fact name={words.privacy.network.columns.setting}>
                            <span className="break-all">{exposedName(one.setting)}</span>
                          </Fact>
                        )}
                        <Fact name={words.privacy.network.columns.off}>
                          {one.canBeOff ? (text?.off ?? "") : words.privacy.network.cannotBeOff}
                        </Fact>
                      </Facts>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </Loaded>
      </Part>

      <Part title={words.privacy.eight.title} about={words.privacy.eight.about}>
        <ul aria-label={words.privacy.eight.title} className="space-y-2">
          {words.privacy.eight.items.map((item) => (
            <li key={item.name} className="flex flex-wrap justify-between gap-x-4 gap-y-1">
              <span>{item.name}</span>
              <span className="text-secondary">{words.privacy.eight.states[item.state]}</span>
            </li>
          ))}
        </ul>
      </Part>
    </Page>
  );
}
