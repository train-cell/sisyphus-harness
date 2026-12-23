/** `run_status` (plan H4, base capabilities): how the run stands in the record. It is on the shelf, not a direct tool. */
import type { KernelAccess } from "../kernel/access.ts";
import type { Tool } from "../tool.ts";
import { CORE } from "./names.ts";

export function runStatusTool(kernel: KernelAccess): Tool {
  return {
    name: "run_status",
    source: CORE,
    toolClass: "session",
    changes: false,
    description:
      "Shows how this run stands: its state, its goal, its checks, what it may change, and changes whose outcome is not known.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    asks: async () => [{ permission: "ledger_read", tool_class: "session" }],
    prepare: async () => ({
      summary: "run_status",
      effects: [],
      async run() {
        const status = await kernel.status();
        return { ok: true, text: JSON.stringify(status), value: status };
      },
    }),
  };
}
