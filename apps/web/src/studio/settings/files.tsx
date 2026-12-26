/**
 * Files (plan §14, H13): the folders and files of the project, as the harness sees them. A folder is opened and left again; nothing is
 * changed or deleted here. A file that holds secrets is listed as hidden, and nobody reads it. The sizes and the backups of the harness
 * are not on the server yet, and the page says so.
 */
import type { FileTree } from "@harness/bff/wire";
import { useState } from "react";
import { useRead } from "../../api/read.ts";
import type { PageProps } from "../../app/page-entry.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { Page, Part } from "../../ui/page.tsx";
import { Button, Notice } from "../../ui/parts.tsx";
import { exposedName } from "../../ui/text.ts";
import { useSettingsWords } from "./words.ts";

export default function Files(_: PageProps) {
  const words = useSettingsWords();
  // The folder that is open, as a path of the project. The empty path is the project itself.
  const [folder, setFolder] = useState("");
  const found = useRead<FileTree>(
    folder === "" ? "/files/tree" : `/files/tree?path=${encodeURIComponent(folder)}`,
  );
  return (
    <Page title={words.files.title} about={words.files.about}>
      <Part title={words.files.here} about={words.files.hereAbout}>
        <div className="flex flex-wrap items-center gap-3">
          <p className="min-w-0 break-all">
            <span className="text-secondary">{words.files.folder}: </span>
            <code>{folder === "" ? "." : exposedName(folder)}</code>
          </p>
          {folder !== "" && (
            <Button isSmall onClick={() => setFolder(parentOf(folder))}>
              {words.files.up}
            </Button>
          )}
        </div>
        <Loaded found={found}>
          {(tree) =>
            tree.items.length === 0 ? (
              <p className="text-secondary">{words.files.none}</p>
            ) : (
              <ul aria-label={words.files.list} className="space-y-2">
                {tree.items.map((item) => (
                  <li
                    key={item.path}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-subtle p-3"
                  >
                    <span className="min-w-0 break-all font-semibold">
                      {exposedName(item.path.split("/").at(-1) ?? item.path)}
                    </span>
                    <span className="text-secondary">
                      {item.hidden ? words.files.hidden : words.files.kinds[item.kind]}
                    </span>
                    {item.kind === "dir" && (
                      <Button isSmall onClick={() => setFolder(item.path)}>
                        {words.files.open}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )
          }
        </Loaded>
      </Part>
      <Part title={words.files.harness.title} about={words.files.harness.about}>
        <Notice tone="quiet" sign="skip" title={words.files.harness.notOnServer} />
      </Part>
    </Page>
  );
}

/** The folder above a path of the project. A path has no `..` in it, so this is only a cut at the last slash. */
const parentOf = (path: string): string => {
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
};
