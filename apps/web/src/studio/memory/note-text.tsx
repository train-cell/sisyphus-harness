/** The text of one note as the memory program reads it. The inbox shows it before a person confirms or refuses the note. */
import { useRead } from "../../api/read.ts";
import { Loaded } from "../../ui/loaded.tsx";
import { exposed } from "../../ui/text.ts";

/** One note as the memory program reads it: its header as the program keeps it, its text, and the path of its file. */
export interface NoteView {
  readonly rel_path: string;
  readonly note: Readonly<Record<string, unknown>>;
  /** The members of the note's header as its file says them: its tags among them. */
  readonly members: Readonly<Record<string, unknown>>;
  readonly body: string;
}

export function NoteText({ projectId, path }: { projectId: string; path: string }) {
  const found = useRead<NoteView>(
    `/memory/note?${new URLSearchParams({ project_id: projectId, path })}`,
  );
  return (
    <Loaded found={found}>
      {(view) => <p className="whitespace-pre-wrap">{exposed(view.body)}</p>}
    </Loaded>
  );
}
