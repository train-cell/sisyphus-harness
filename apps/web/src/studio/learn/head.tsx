/** The head that all pages of "Learn" share: the title from `pages.ts`, and the way to the other pages, also on a phone, where the menu is closed. */
import type { ReactNode } from "react";
import { linkTo, usePath } from "../../ui/address.ts";
import { useLayout } from "../../ui/layout.ts";
import { Page } from "../../ui/page.tsx";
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
      {children}
    </Page>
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
