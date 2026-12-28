/** The rights of a job: what its description needs, as the row that the kernel holds its runs to, and as words for a person. */
import { describe, expect, it } from "vitest";
import type { CommandBlueprint, TaskBlueprint } from "../src/blueprint.ts";
import { rightsOf } from "../src/rights.ts";
import { rightsText } from "../src/say.ts";
import { remind, taskText } from "./support/lab.ts";

const task = (more: Partial<TaskBlueprint>): TaskBlueprint => ({
  ...(taskText("succeed") as TaskBlueprint),
  ...more,
});
const every: TaskBlueprint["tool_classes"] = [
  ...(["read", "search", "edit", "write", "shell", "test", "code"] as const),
  ...(["memory", "session", "agent"] as const),
];

describe("the rights of a job", () => {
  it("that only says its text are none", () => {
    expect(rightsOf(remind("Πάρε τα χάπια"))).toEqual([]);
    expect(rightsText([], "el")).toBe("κανένα");
    expect(rightsText([], "en")).toBe("none");
  });

  it("that plans are to read, and nothing that changes anything", () => {
    const rights = rightsOf(task({ mode: "plan", editable_scope: [], tool_classes: every }));
    expect(rights).toEqual([
      { permission: "fs_read", scopes: ["."] },
      { permission: "process_exec", scopes: ["*"] },
      { permission: "memory_read", scopes: ["*"] },
      { permission: "session_read", scopes: ["*"] },
      { permission: "ledger_read", scopes: ["*"] },
      { permission: "model_call", scopes: ["*"] },
    ]);
    // Also when its description names a place that may change, which a plan never does.
    expect(rightsOf(task({ mode: "plan", editable_scope: ["docs"], tool_classes: every }))).toEqual(
      rights,
    );
  });

  it("that works in a copy are to change its places and no other ones", () => {
    const rights = rightsOf(
      task({ mode: "worktree", editable_scope: ["docs", "a.md"], tool_classes: every }),
    );
    expect(rights).toContainEqual({ permission: "fs_write", scopes: ["docs", "a.md"] });
    expect(rights).toContainEqual({ permission: "memory_write", scopes: ["*"] });
    // A row names 32 places at most. The contract of the run still has every one of them, and the kernel holds it to both.
    const editable_scope = Array.from({ length: 33 }, (_, index) => `part-${index}`);
    const many = rightsOf(task({ mode: "worktree", editable_scope, tool_classes: every }));
    expect(many).toContainEqual({ permission: "fs_write", scopes: ["."] });
  });

  it("that runs a command are to read and to run it, and in a copy to change its places", () => {
    const command: CommandBlueprint = {
      ...{ format: "cron_blueprint/1", kind: "person_command", command: "git status" },
      project: { project_id: "proj-alpha", root: "/work/alpha", display_name: "Άλφα" },
      ...{ mode: "plan", editable_scope: [], deadline_minutes: 5 },
    };
    const runs = { permission: "process_exec", scopes: ["*"] };
    expect(rightsOf(command)).toEqual([{ permission: "fs_read", scopes: ["."] }, runs]);
    expect(rightsOf({ ...command, mode: "worktree", editable_scope: ["docs"] })).toEqual([
      { permission: "fs_read", scopes: ["."] },
      { permission: "fs_write", scopes: ["docs"] },
      runs,
    ]);
  });

  it("are no more than its kinds of tools need, and the network is never among them by itself", () => {
    const only = rightsOf(
      task({ mode: "worktree", editable_scope: ["docs"], tool_classes: ["read", "network"] }),
    );
    expect(only).toEqual([{ permission: "fs_read", scopes: ["."] }]);
    expect(rightsOf(task({ tool_classes: [] }))).toEqual([]);
  });

  it("are said in words that a person understands, in Greek and in English", () => {
    const rights = rightsOf(
      task({
        mode: "worktree",
        editable_scope: ["docs"],
        tool_classes: ["read", "write", "shell"],
      }),
    );
    const named = [...rights, { permission: "network_connect" as const, scopes: ["example.com"] }];
    expect(rightsText(named, "el")).toBe(
      "διαβάζει όλο το έργο · αλλάζει: docs · τρέχει εντολές · network_connect: example.com",
    );
    expect(rightsText(named, "en")).toBe(
      "reads the whole project · changes: docs · runs commands · network_connect: example.com",
    );
  });
});
