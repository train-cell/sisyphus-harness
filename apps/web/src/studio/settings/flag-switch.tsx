/** One switch of the program (`flags`), as the person at this computer turns it. The state that is shown is the one that the server has said. */
import type { MethodResults } from "@harness/protocol";
import { useChange } from "../../api/change.ts";
import { useRead } from "../../api/read.ts";
import { Switch } from "../../ui/fields.tsx";
import { Loaded } from "../../ui/loaded.tsx";
import { answerOf, SwitchSaid } from "../learn/auto-switch.tsx";
import { useSettingsWords } from "./words.ts";

type Flags = MethodResults["flags.list"];
type Flag = Flags["items"][number];

/** All that this program knows, and more: it has fewer than a hundred. */
const FLAGS = "/flags?limit=200";
const isOnIn = ({ value }: Pick<Flag, "value">): boolean =>
  value.kind === "switch" && value.value === true;

export function useFlag(flagId: string) {
  const found = useRead<Flags>(FLAGS);
  // A switch that nobody has touched has no row, and is off. Only a value for every model counts.
  const row = found.data?.items.find((one) => one.flag_id === flagId && one.model_id === "*");
  return { found, isOn: row !== undefined && isOnIn(row) };
}

/** For a switch that is off until somebody turns it on. `also`: what is read again after it, beside the switches. */
export function FlagSwitch({
  flagId,
  label,
  about,
  also = [],
}: {
  flagId: string;
  label: string;
  about: string;
  also?: readonly string[];
}) {
  const words = useSettingsWords();
  const { found, isOn } = useFlag(flagId);
  const change = useChange<object, Flag>({
    method: "PUT",
    path: "/flags",
    touches: ["/flags", ...also],
  });
  const set = (next: boolean) =>
    void change.send({
      ...{ flag_id: flagId, model_id: "*", proven_benefit: false },
      value: { kind: "switch", value: next },
      default_value: { kind: "switch", value: false },
    });
  return (
    <Loaded found={found}>
      {() => (
        <div className="space-y-2">
          <Switch
            label={label}
            about={about}
            isOn={isOn}
            isBusy={change.state.at === "sending"}
            onChange={set}
          />
          <SwitchSaid
            state={answerOf(change.state, isOnIn)}
            isOn={isOn}
            isOld={found.isError}
            done={words.common.saved}
          />
        </div>
      )}
    </Loaded>
  );
}
