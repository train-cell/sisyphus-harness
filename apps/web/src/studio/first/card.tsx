/** On the first page, until the person has opened the guide or has said that they do not want it. Then never again on this computer. */
import type { SiteFirstGuide } from "@harness/bff";
import { useChange } from "../../api/change.ts";
import { useRead } from "../../api/read.ts";
import { Button, LinkButton } from "../../ui/parts.tsx";
import { useFirstWords } from "./words.ts";

export const GUIDE = "/first-guide";

export function FirstCard() {
  const words = useFirstWords();
  const { data } = useRead<SiteFirstGuide>(GUIDE);
  const seen = useChange({ method: "POST", path: GUIDE, touches: [GUIDE] });
  // While nobody knows, nothing is offered: a card that comes and goes would be worse than none.
  if (data === undefined || data.is_seen) return null;
  return (
    <section
      aria-labelledby="first-card"
      className="mb-10 space-y-3 rounded-md border border-strong bg-surface p-4"
    >
      <h2 id="first-card" className="text-lg font-semibold">
        {words.card.title}
      </h2>
      <p className="max-w-prose text-secondary">{words.about}</p>
      <div className="flex flex-wrap gap-3">
        <LinkButton to="/learn/first" look="main">
          {words.card.open}
        </LinkButton>
        <Button isBusy={seen.state.at === "sending"} onClick={() => void seen.send({})}>
          {words.card.no}
        </Button>
      </div>
    </section>
  );
}
