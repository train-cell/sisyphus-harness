/**
 * The eight kinds of organ and what each one may do to its ring (plan H3). The names come from `organ.schema.json`, through the
 * generated protocol package, and are never typed again here. The maps below are checked against that list by the types.
 */
import { type ContractTypes, SCHEMA_FILES } from "@harness/protocol";

export type ArtifactKind = ContractTypes["ArtifactKind"];
export type OrganKind = ContractTypes["OrganKind"];
export type OrganRing = ContractTypes["OrganRing"];
export type PermissionName = ContractTypes["PermissionName"];

interface SchemaEnums {
  readonly $defs: { readonly OrganKind: { readonly enum: readonly string[] } };
}

/** The kinds of the schema, in the order of the schema. */
export const ORGAN_KINDS: readonly OrganKind[] = (
  JSON.parse(SCHEMA_FILES["organ.schema.json"] ?? "null") as SchemaEnums
).$defs.OrganKind.enum as OrganKind[];

/** Ring 1 is code inside the host, Ring 2B executable content and rights, Ring 2A declarative text and data. */
export const RING_RANK: Readonly<Record<OrganRing, number>> = {
  ring_2a: 0,
  ring_2b: 1,
  ring_1: 2,
};

/** The least ring a kind can have (H3, "Allowed delivery"). A gateway, a backend or a surface is code inside the host. */
export const KIND_FLOOR: Readonly<Record<OrganKind, OrganRing>> = {
  skill_hook: "ring_2a",
  tokenizer: "ring_2a",
  toolpack: "ring_2b",
  automation: "ring_2b",
  gateway: "ring_1",
  backend: "ring_1",
  surface: "ring_1",
  memory_context: "ring_2a",
};

/**
 * The kind of artifact that the kernel stores for each organ kind. A plugin that brings a hook is stored as a `hook` (`kernelKindOf`). The
 * kernel derives its own floor from that kind, so the two agree on the floor of a kind. A gateway, a backend and a surface are stored as
 * core code, which is Ring 1 in the kernel.
 */
export const KERNEL_KIND: Readonly<Record<OrganKind, ArtifactKind>> = {
  skill_hook: "skill",
  tokenizer: "tokenizer_profile",
  toolpack: "mcp_policy",
  automation: "cron_blueprint",
  gateway: "core_code",
  backend: "core_code",
  surface: "core_code",
  memory_context: "context_policy",
};

/**
 * A right that can act outside the plugin's own inputs raises it to Ring 2B. Reading the plugin's own input does not. The kernel
 * sees no rights in an artifact, so this rule lives in the SDK only; the kernel checks rights at run time.
 */
export const RIGHT_RAISES: Readonly<Record<PermissionName, boolean>> = {
  fs_read: false,
  fs_write: true,
  process_exec: true,
  network_connect: true,
  secret_use: true,
  memory_read: false,
  memory_write: true,
  session_read: false,
  ledger_read: false,
  gateway_send: true,
  cron_register: true,
  screen_capture: true,
  microphone_record: true,
  browser_control: true,
  container_run: true,
  remote_shell: true,
  ui_panel: false,
  model_call: true,
};

/** The rights the schema names, as the keys of `RIGHT_RAISES`. A right that the schema adds must be decided here. */
export const PERMISSION_NAMES = Object.keys(RIGHT_RAISES) as PermissionName[];
