/**
 * A run on the screen of an editor. It shows what a terminal shows, in the same words. Somebody there can say no to a question, and never yes:
 * the editor is a program that anybody can have started, and it may answer by itself (plan §6.2). So the yes comes from `approve` in a terminal.
 */
import type { Brought, EditorView } from "@harness/acp";
import { BRAND } from "@harness/protocol";
import type { Output } from "../output.ts";
import { beginText } from "../show/contract.ts";
import { EventLines, type RunEvent } from "../show/events.ts";
import type { Look } from "../show/look.ts";
import { everySignInALine } from "../show/signs.ts";
import type { Afterwards, Stage } from "../work/attend.ts";

export interface EditorStageOptions {
  readonly editor: EditorView;
  readonly brought: readonly Brought[];
  readonly output: Output;
  readonly look: Look;
  readonly afterwards: (work: Afterwards) => void;
}

/** An event as the editor shows it: the words and the calls of the model, or a line of the harness. */
export function shower(editor: EditorView, output: Output, look: Look): (event: RunEvent) => void {
  const lines = new EventLines(output, look, false);
  return (event) => {
    if (editor.show(event)) return;
    const line = lines.lineOf(event);
    if (line !== null) editor.note(line);
  };
}

export class EditorStage implements Stage {
  readonly show: (event: RunEvent) => void;
  readonly afterwards: (work: Afterwards) => void;
  readonly brought: readonly Brought[];
  readonly #editor: EditorView;
  readonly #look: Look;
  #runId: string | null = null;

  constructor({ editor, brought, output, look, afterwards }: EditorStageOptions) {
    this.#editor = editor;
    this.brought = brought;
    this.#look = look;
    this.show = shower(editor, output, look);
    this.afterwards = afterwards;
  }

  /** The run of this prompt, the last one when another model took it over. Null when none has begun. */
  get runId(): string | null {
    return this.#runId;
  }

  readonly sitting: Stage["sitting"] = {
    through: "acp",
    ask: async (text, signal, { question, kept }) => {
      // Nobody could answer it at another place, so it is not shown as one that waits.
      if (kept === null) return null;
      const { approval, short_code } = kept;
      return this.#editor.ask(
        {
          id: approval.approval_id,
          title: everySignInALine(question.summary),
          toolClass: question.request?.tool_class ?? "",
          text,
          command: `${BRAND.command} approve ${short_code}`,
        },
        signal,
      );
    },
  };

  async begins({ grant: { run } }: Parameters<Stage["begins"]>[0]): Promise<void> {
    this.#runId = run.run_id;
    this.#editor.note(beginText(run.contract, null, this.#look));
  }

  async goesOver(notice: string): Promise<void> {
    this.#editor.closeCalls();
    this.#editor.note(`→ ${notice}`);
  }

  endText(): void {
    // intentionally empty: every update of an editor is whole, so no line of the text is still open
  }
}
