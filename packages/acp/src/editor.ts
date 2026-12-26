/**
 * What one conversation shows in the editor. The words of the model are its messages. What the harness says of itself never comes in the voice
 * of the model: its lines are thoughts, and a question and a result are calls of their own, so no text of a model can look like one.
 */
import type {
  AgentContext,
  RequestPermissionResponse,
  SessionUpdate,
  ToolCall,
  ToolCallContent,
  ToolKind,
} from "@agentclientprotocol/sdk";
import { methods } from "@agentclientprotocol/sdk";
import type { ContractTypes, JsonValue } from "@harness/protocol";
import { oneLine, visible } from "@harness/tools/text";
import type { Words } from "./words.ts";

export type RunEvent = ContractTypes["RunEvent"];
type Payload = { readonly [name: string]: JsonValue | undefined };

const MOST_TITLE = 300;
const NO = "no";

/** A question of the kernel that waits for a person. */
export interface EditorQuestion {
  readonly id: string;
  /** One line about it. */
  readonly title: string;
  readonly toolClass: string;
  /** All that a person has to know: the whole command, its folder, what it may use. */
  readonly text: string;
  /** What allows it in a terminal. */
  readonly command: string;
}

export interface EditorResult {
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly isGood: boolean;
}

const KINDS: Readonly<Record<string, ToolKind>> = {
  read: "read",
  search: "search",
  write: "edit",
  edit: "edit",
  shell: "execute",
  code: "execute",
  browser: "fetch",
  agent: "think",
};

const textOf = (value: JsonValue | undefined): string => (typeof value === "string" ? value : "");
const said = (text: string) => ({ type: "text", text }) as const;
const inCall = (text: string): ToolCallContent[] =>
  text === "" ? [] : [{ type: "content", content: said(text) }];
/**
 * Text that an editor shows letter by letter. Editors read what they get as Markdown, and there a command can hide a part of itself. The fence
 * is longer than any that stands in the text.
 */
function fenced(text: string): string {
  // One after the other: a text can have more of them than a call can take.
  let longest = 2;
  for (const [signs] of text.matchAll(/`+/g)) longest = Math.max(longest, signs.length);
  const fence = "`".repeat(longest + 1);
  return `${fence}text\n${text}\n${fence}`;
}
/** The ID of a call is the model's, and two calls of a conversation can have the same one. */
const callOf = (run: string, { turn, call }: Payload): string => `${run}/${turn}/${call}`;

export class EditorView {
  readonly #client: AgentContext;
  readonly #sessionId: string;
  readonly #words: Words;
  /** Calls that have begun and have no result yet. */
  readonly #open = new Set<string>();
  /** The last thing that was sent. Before it everything else has been written. */
  #last: Promise<void> = Promise.resolve();

  constructor(client: AgentContext, sessionId: string, words: Words) {
    this.#client = client;
    this.#sessionId = sessionId;
    this.#words = words;
  }

  /** The words of the person, when their conversation is shown again. */
  person(text: string): void {
    this.#send({ sessionUpdate: "user_message_chunk", content: said(visible(text)) });
  }

  /** A line of the harness itself. */
  note(text: string): void {
    const shown = visible(text);
    const body = shown.includes("\n") ? fenced(shown) : shown;
    this.#send({ sessionUpdate: "agent_thought_chunk", content: said(`${body}\n\n`) });
  }

  /** Words and calls of the model. False: the event is of another kind, and the caller says it in its own words. */
  show(event: RunEvent): boolean {
    const payload = event.payload as Payload;
    switch (event.event_type) {
      case "token_delta": {
        const text = visible(textOf(payload.text));
        if (text !== "") this.#send({ sessionUpdate: "agent_message_chunk", content: said(text) });
        return true;
      }
      case "tool_start":
        this.#begins(callOf(event.run_id, payload), payload);
        return true;
      case "tool_result":
        this.#ends(callOf(event.run_id, payload), payload);
        return true;
      case "status":
        // What the editor has shown cannot be taken back, so the person is told why it comes twice.
        if (payload.drop_text === true)
          this.#send({
            sessionUpdate: "agent_message_chunk",
            content: said(`\n\n*${this.#words.onceMore}*\n\n`),
          });
        return false;
      default:
        return false;
    }
  }

  /** How it came out. Nothing that is still open will have a result after this. */
  result({ id, title, text, isGood }: EditorResult): void {
    this.closeCalls();
    this.#send({
      sessionUpdate: "tool_call",
      toolCallId: `result-${id}`,
      title: oneLine(title, MOST_TITLE),
      kind: "other",
      status: isGood ? "completed" : "failed",
      content: inCall(fenced(visible(text))),
    });
  }

  closeCalls(): void {
    for (const toolCallId of this.#open)
      this.#send({
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "failed",
        content: inCall(this.#words.unknownEnd),
      });
    this.#open.clear();
  }

  /**
   * Shows a question of the kernel. False: somebody at the editor has said no. Null: nobody has answered here, whatever the editor has sent,
   * because nothing proves that a person sits there (plan §6.2). When `signal` ends, the question is closed in the editor too.
   */
  async ask(question: EditorQuestion, signal: AbortSignal): Promise<false | null> {
    if (signal.aborted) return null;
    const { id, title, toolClass, text, command } = question;
    const { no, allowAt, saidNo, isOver } = this.#words;
    const all = fenced(visible(text));
    // It stands in the conversation first, whole, and it stays there: an editor can be set to answer without showing it to anybody.
    const call: ToolCall = {
      toolCallId: `question-${id}`,
      title: oneLine(title, MOST_TITLE),
      kind: KINDS[toolClass] ?? "other",
      status: "pending",
      content: inCall(`${all}\n\n${allowAt(command)}`),
    };
    this.#send({ sessionUpdate: "tool_call", ...call });
    let isNo = false;
    const closes = () =>
      this.#send({
        sessionUpdate: "tool_call_update",
        toolCallId: call.toolCallId,
        status: isNo ? "failed" : "completed",
        content: inCall(`${all}\n\n${isNo ? saidNo : isOver}`),
      });
    signal.addEventListener("abort", closes, { once: true });
    const answer = await this.#client
      .request(
        methods.client.session.requestPermission,
        {
          sessionId: this.#sessionId,
          toolCall: call,
          options: [{ optionId: NO, name: no, kind: "reject_once" }],
        },
        { cancellationSignal: signal, stopWaitingOnCancel: true },
      )
      // intentionally ignored: an editor that cannot ask has not answered, and the question waits for a terminal
      .catch((): RequestPermissionResponse => ({ outcome: { outcome: "cancelled" } }));
    // The library hands on whatever the editor has sent, also a word that is no answer at all.
    const { outcome } = (answer ?? {}) as Partial<RequestPermissionResponse>;
    isNo = outcome?.outcome === "selected" && outcome.optionId === NO;
    return isNo ? false : null;
  }

  #begins(toolCallId: string, payload: Payload): void {
    this.#open.add(toolCallId);
    const title = textOf(payload.summary) || textOf(payload.tool);
    this.#send({
      sessionUpdate: "tool_call",
      toolCallId,
      title: oneLine(title, MOST_TITLE),
      kind: KINDS[textOf(payload.tool_class)] ?? "other",
      status: "in_progress",
    });
  }

  #ends(toolCallId: string, payload: Payload): void {
    const isGood = payload.ok === true;
    const end = {
      toolCallId,
      status: isGood ? ("completed" as const) : ("failed" as const),
      content: inCall(isGood ? "" : textOf(payload.code)),
    };
    // A call that was refused has never begun.
    if (this.#open.delete(toolCallId)) this.#send({ sessionUpdate: "tool_call_update", ...end });
    else
      this.#send({
        sessionUpdate: "tool_call",
        ...end,
        kind: "other",
        title: oneLine(textOf(payload.tool), MOST_TITLE),
      });
  }

  /** Waits until the editor has taken all of it, or the signal ends: whoever reads nothing keeps nobody here. */
  async taken(signal: AbortSignal): Promise<void> {
    const ended = Promise.withResolvers<void>();
    const end = () => ended.resolve();
    if (signal.aborted) return;
    signal.addEventListener("abort", end, { once: true });
    await Promise.race([this.#last, ended.promise]);
    signal.removeEventListener("abort", end);
  }

  #send(update: SessionUpdate): void {
    this.#last = this.#client
      .notify(methods.client.session.update, { sessionId: this.#sessionId, update })
      // intentionally ignored: whoever has gone hears nothing, and the end of the connection ends the run
      .catch(() => undefined);
  }
}
