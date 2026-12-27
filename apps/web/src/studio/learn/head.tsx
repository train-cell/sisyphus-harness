/**
 * The head that all pages of "Learn" share: the title from `pages.ts`, the way to the other pages, also on a phone, where the menu is closed,
 * and why evolution waits now (plan §15), as long as it does.
 */
import { type BudgetView, evolutionPausesOf, type HardwareStatus } from "@harness/bff/wire";
import type { ReactNode } from "react";
import { useRead } from "../../api/read.ts";
import { useFrameWords } from "../../app/words.ts";
import { linkTo, usePath } from "../../ui/address.ts";
import { useLayout } from "../../ui/layout.ts";
import { Page } from "../../ui/page.tsx";
import { State } from "../../ui/parts.tsx";
import { pages } from "./pages.ts";
import { useLearnWords } from "./words.ts";

/** The address of a page of this area, as it stands in `pages.ts`. */
export type LearnPath =
  | "/learn"
  | `/learn/${"approve" | "change" | "refused" | "gaps" | "ideas" | "money" | "parts" | "safety"}`;

export function LearnPage({
  path,
  about,
  actions,
  isWide = false,
  children,
}: {
  path: LearnPath;
  about?: ReactNode;
  actions?: ReactNode;
  isWide?: boolean;
  children: ReactNode;
}) {
  const language = useLayout((layout) => layout.language);
  const title = pages.find((page) => page.path === path)?.title[language] ?? path;
  return (
    <Page title={title} isWide={isWide} about={about} actions={actions}>
      <Ways here={path} />
      <Paused />
      {children}
    </Page>
  );
}

const LOOK_AGAIN_MS = 10_000;

/** The mark of a pause, with each reason that holds now. While nothing holds, and while nobody knows, there is none. */
function Paused() {
  const { computer: words } = useFrameWords();
  const hardware = useRead<HardwareStatus>("/hardware/status", { every: LOOK_AGAIN_MS });
  const budget = useRead<BudgetView>("/budget", { every: LOOK_AGAIN_MS });
  const month = budget.data?.rows.find(({ scope, name }) => scope === "month" && name === null);
  const why =
    hardware.data === undefined || hardware.isError
      ? []
      : evolutionPausesOf(hardware.data.machine.background_waits_for, month ?? null);
  // It begins while somebody reads the page, so whoever hears the page hears it too.
  return (
    <div role="status" className="empty:hidden">
      {why.length > 0 && (
        <State sign="pause" tone="warn">
          {words.paused(why.map((one) => words.reasons[one] ?? one).join(", "))}
        </State>
      )}
    </div>
  );
}

function Ways({ here }: { here: LearnPath }) {
  const words = useLearnWords();
  const language = useLayout((layout) => layout.language);
  // The page of one change is below "Before and after": there the link leads back to the choice, so it is not the page that is open.
  const isExact = usePath() === here;
  return (
    <nav aria-label={words.ways} className="border-y border-subtle py-1">
      <ul className="-mx-2 flex flex-wrap gap-x-1">
        {pages.map(({ path, title }) => (
          <li key={path}>
            <a
              {...linkTo(path)}
              aria-current={path === here ? (isExact ? "page" : "true") : undefined}
              className={`flex min-h-9 items-center rounded px-2 text-sm hover:bg-elevated ${path === here ? "font-semibold text-amber" : "text-secondary hover:text-primary"}`}
            >
              {title[language]}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
