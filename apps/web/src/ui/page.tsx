/** The body of a page: one heading, what the page is for, what one can do, and the content. It names the tab of the browser as well. */
import { type ReactNode, useEffect } from "react";
import { NAME } from "./name.ts";

/** The name of the tab in the browser. */
export function useTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} · ${NAME}`;
  }, [title]);
}

export function Page({
  title,
  about,
  actions,
  isWide = false,
  children,
}: {
  title: string;
  about?: ReactNode;
  actions?: ReactNode;
  /** For tables and drawings. Text alone is easier to read in a narrow column. */
  isWide?: boolean;
  children: ReactNode;
}) {
  useTitle(title);
  return (
    <main
      id="content"
      tabIndex={-1}
      className={`mx-auto w-full min-w-0 space-y-8 p-4 outline-none sm:p-6 lg:p-8 ${isWide ? "max-w-[96rem]" : "max-w-5xl"}`}
    >
      <header className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
        <div className="min-w-0 max-w-prose space-y-1.5">
          <h1 className="text-2xl font-semibold tracking-tight text-balance">{title}</h1>
          {about !== undefined && <div className="text-secondary">{about}</div>}
        </div>
        {actions !== undefined && <div className="flex flex-wrap gap-2">{actions}</div>}
      </header>
      {children}
    </main>
  );
}

/** A part of a page with a heading of its own. */
export function Part({
  title,
  about,
  actions,
  children,
}: {
  title: string;
  about?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
        <div className="min-w-0 max-w-prose">
          <h2 className="text-lg font-semibold">{title}</h2>
          {about !== undefined && <div className="mt-0.5 text-secondary">{about}</div>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}
