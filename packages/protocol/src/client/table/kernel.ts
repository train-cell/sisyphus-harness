/** The `kernel.*` methods: liveness, version, health, shutdown and resource status (kernel.rs). */
import { int, literal, nullable, object, oneOf, str } from "../checks.ts";
import { ANY, type NoParams, OWNER_SYSTEM, type Specs } from "./shape.ts";

export interface KernelMethods {
  "kernel.ping": { params: NoParams; result: { pong: true } };
  "kernel.version": {
    params: NoParams;
    result: { server_version: string; protocol: { major: number; minor: number } };
  };
  "kernel.health": {
    params: NoParams;
    result: {
      status: "ok" | "stopping";
      instance_id: string;
      server_version: string;
      clients: number;
    };
  };
  "kernel.shutdown": { params: NoParams; result: { stopping: true } };
  "kernel.resource_status": {
    params: NoParams;
    result: { clients: number; max_clients: number; free_bytes: number | null };
  };
}

type Version = KernelMethods["kernel.version"]["result"];
type Health = KernelMethods["kernel.health"]["result"];
type Resources = KernelMethods["kernel.resource_status"]["result"];

const none = object<NoParams>({});

export const kernelSpecs: Specs<KernelMethods> = {
  "kernel.ping": {
    principals: ANY,
    writes: false,
    repeat: "none",
    types: { params: null, result: "Pong" },
    params: none,
    result: object<KernelMethods["kernel.ping"]["result"]>({ pong: literal(true) }),
  },
  "kernel.version": {
    principals: ANY,
    writes: false,
    repeat: "none",
    types: { params: null, result: "Version" },
    params: none,
    result: object<Version>({
      server_version: str,
      protocol: object<Version["protocol"]>({ major: int, minor: int }),
    }),
  },
  "kernel.health": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: null, result: "Health" },
    params: none,
    result: object<Health>({
      status: oneOf("ok", "stopping"),
      instance_id: str,
      server_version: str,
      clients: int,
    }),
  },
  "kernel.shutdown": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "not_safe",
    types: { params: null, result: "Stopping" },
    params: none,
    result: object<KernelMethods["kernel.shutdown"]["result"]>({ stopping: literal(true) }),
  },
  "kernel.resource_status": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: null, result: "ResourceStatus" },
    params: none,
    result: object<Resources>({ clients: int, max_clients: int, free_bytes: nullable(int) }),
  },
};
