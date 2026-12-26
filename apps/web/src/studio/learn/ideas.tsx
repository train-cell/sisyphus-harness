/**
 * /learn/ideas: the cards of the radar of sources, as quoted text from outside (plan §10.2; M7.4 R9). A source's address is shown as text,
 * never as a link, and nothing on this page opens it. Every word of a card is text: the page runs nothing from it.
 */
import type { ContractTypes } from "@harness/protocol";
import { useList } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { useFormat } from "../../ui/format.ts";
import { Empty } from "../../ui/loaded.tsx";
import { Button } from "../../ui/parts.tsx";
import { exposed } from "../../ui/text.ts";
import { LearnPage } from "./head.tsx";
import { useLearnWords } from "./words.ts";

const PAGE = 20;

type IdeaCard = ContractTypes["IdeaCard"];

export default function Ideas(_: PageProps) {
  const words = useLearnWords();
  const found = useList<IdeaCard>(`/ideas?limit=${PAGE}`);
  const { data } = found;
  return (
    <LearnPage path="/learn/ideas" about={words.ideas.about}>
      {data === undefined ? (
        found.error === null ? null : (
          <p className="text-sm text-secondary">{words.ideas.unreadable}</p>
        )
      ) : data.length === 0 ? (
        <Empty sign="skip" title={words.ideas.none}>
          <p>{words.ideas.noneAbout}</p>
        </Empty>
      ) : (
        <>
          <ul>
            {data.map((card) => (
              <Card key={card.idea_id} card={card} />
            ))}
          </ul>
          {found.isMore ? (
            <Button isBusy={found.isReadingMore} onClick={found.more}>
              {words.ideas.more}
            </Button>
          ) : null}
        </>
      )}
    </LearnPage>
  );
}

function Card({ card }: { card: IdeaCard }) {
  const words = useLearnWords();
  const format = useFormat();
  return (
    <li className="space-y-2 border-t border-subtle py-4 first:border-t-0 first:pt-1">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
        <span className="font-semibold">{words.ideas.state[card.state]}</span>
        <time dateTime={card.created_at} className="text-secondary">
          {format.time(card.created_at)}
        </time>
      </div>
      <blockquote className="whitespace-pre-line border-l-2 border-subtle pl-3 text-sm">
        {exposed(card.summary)}
      </blockquote>
      <p className="text-xs text-secondary">{words.ideas.quoted}</p>
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
        <dt className="text-secondary">{words.ideas.source}</dt>
        <dd className="break-all">
          <code>{exposed(card.source_url)}</code>
          <span className="block text-xs text-secondary">{words.ideas.sourceNote}</span>
        </dd>
        {card.source_version === null ? null : (
          <>
            <dt className="text-secondary">{words.ideas.version}</dt>
            <dd>{exposed(card.source_version)}</dd>
          </>
        )}
        <dt className="text-secondary">{words.ideas.license}</dt>
        <dd>{card.license === null ? words.ideas.notWritten : exposed(card.license)}</dd>
        {card.reason === null ? null : (
          <>
            <dt className="text-secondary">{words.ideas.reason}</dt>
            <dd>{exposed(card.reason)}</dd>
          </>
        )}
      </dl>
    </li>
  );
}
