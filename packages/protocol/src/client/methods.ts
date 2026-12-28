/**
 * The method table of the client (decision 0002, "Method table"; plan Appendix B). Every method the kernel registers
 * has its parameter type, its answer type, who may call it, whether it changes something and whether it takes a
 * `command_id`. The parameters are checked before a request is sent and the answer is checked before it is returned.
 * A method that the kernel does not register answers -32601, and a method that is not in this table cannot be called.
 *
 * The table is split by namespace under ./table/. This file joins them; a name that two namespaces share would be
 * silently overwritten, so the count of the joined table is checked against the namespace totals in the tests.
 */
import { withCommandId } from "./checks.ts";
import type { AbilityMethods } from "./table/ability.ts";
import { abilitySpecs } from "./table/ability.ts";
import type { AccountMethods } from "./table/accounts.ts";
import { accountSpecs } from "./table/accounts.ts";
import type { CodeMethods } from "./table/code.ts";
import { codeSpecs } from "./table/code.ts";
import type { EntryMethods } from "./table/entries.ts";
import { entrySpecs } from "./table/entries.ts";
import type { GuardMethods } from "./table/guards.ts";
import { guardSpecs } from "./table/guards.ts";
import type { JobsMethods } from "./table/jobs.ts";
import { jobsSpecs } from "./table/jobs.ts";
import type { KernelMethods } from "./table/kernel.ts";
import { kernelSpecs } from "./table/kernel.ts";
import type { LedgerMethods } from "./table/ledger.ts";
import { ledgerSpecs } from "./table/ledger.ts";
import type { MemoryMethods } from "./table/memory.ts";
import { memorySpecs } from "./table/memory.ts";
import type { OrganMethods } from "./table/organs.ts";
import { organSpecs } from "./table/organs.ts";
import type { PromotionMethods } from "./table/promotion.ts";
import { promotionSpecs } from "./table/promotion.ts";
import type { ProviderMethods } from "./table/provider.ts";
import { providerSpecs } from "./table/provider.ts";
import type { RecordMethods } from "./table/records.ts";
import { recordSpecs } from "./table/records.ts";
import type { RolloutMethods } from "./table/rollout.ts";
import { rolloutSpecs } from "./table/rollout.ts";
import type { RouteMethods } from "./table/route.ts";
import { routeSpecs } from "./table/route.ts";
import type { RunMethods } from "./table/run.ts";
import { runSpecs } from "./table/run.ts";
import type { Spec } from "./table/shape.ts";
import type { StoreMethods } from "./table/store.ts";
import { storeSpecs } from "./table/store.ts";
import type { TokenMethods } from "./table/tokens.ts";
import { tokenSpecs } from "./table/tokens.ts";
import type { ToolServerMethods } from "./table/tool-servers.ts";
import { toolServerSpecs } from "./table/tool-servers.ts";
import type { TraceMethods } from "./table/trace.ts";
import { traceSpecs } from "./table/trace.ts";
import type { TrustMethods } from "./table/trust.ts";
import { trustSpecs } from "./table/trust.ts";
import type { WorkMethods } from "./table/work.ts";
import { workSpecs } from "./table/work.ts";

/** Every method the client knows, with its parameters and its answer. */
export interface MethodTable
  extends KernelMethods,
    RunMethods,
    JobsMethods,
    WorkMethods,
    StoreMethods,
    LedgerMethods,
    EntryMethods,
    RecordMethods,
    MemoryMethods,
    OrganMethods,
    TokenMethods,
    TraceMethods,
    TrustMethods,
    GuardMethods,
    CodeMethods,
    ProviderMethods,
    ToolServerMethods,
    AbilityMethods,
    PromotionMethods,
    RolloutMethods,
    AccountMethods,
    RouteMethods {}

export type MethodName = keyof MethodTable;
export type MethodParams = { readonly [M in MethodName]: MethodTable[M]["params"] };
export type MethodResults = { readonly [M in MethodName]: MethodTable[M]["result"] };
/** Every write may carry its command ID; the envelope takes it out before the parameters are checked. */
export type ParamsOf<M extends MethodName> = Omit<MethodTable[M]["params"], "command_id"> & {
  readonly command_id?: string;
};
export type ResultOf<M extends MethodName> = MethodTable[M]["result"];

export type MethodSpec<M extends MethodName> = Spec<ParamsOf<M>, ResultOf<M>>;

const JOINED = {
  ...kernelSpecs,
  ...runSpecs,
  ...jobsSpecs,
  ...workSpecs,
  ...storeSpecs,
  ...ledgerSpecs,
  ...entrySpecs,
  ...recordSpecs,
  ...memorySpecs,
  ...organSpecs,
  ...tokenSpecs,
  ...traceSpecs,
  ...trustSpecs,
  ...guardSpecs,
  ...codeSpecs,
  ...providerSpecs,
  ...toolServerSpecs,
  ...abilitySpecs,
  ...promotionSpecs,
  ...rolloutSpecs,
  ...accountSpecs,
  ...routeSpecs,
};

/** Every write may carry its command ID (a `same_key` write takes one and ignores it): the envelope is checked here. */
function envelopes<T extends Record<string, Spec<unknown, unknown>>>(specs: T): T {
  const out: Record<string, Spec<unknown, unknown>> = {};
  for (const [name, spec] of Object.entries(specs)) {
    out[name] =
      spec.repeat === "command_id" || spec.repeat === "same_key"
        ? { ...spec, params: withCommandId(spec.params) }
        : spec;
  }
  return out as T;
}

export const METHODS: { readonly [M in MethodName]: MethodSpec<M> } = envelopes(JOINED);

export function isMethod(name: string): name is MethodName {
  return Object.hasOwn(METHODS, name);
}
