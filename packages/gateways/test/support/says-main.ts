/** Writes many pieces of text into a run, as its own process: a test that starts it and waits for its end reads nothing meanwhile. */
import { KernelClient } from "@harness/protocol";
import { required } from "./points.ts";

const kernel = await KernelClient.connect({ appHome: required("GW_APP_HOME"), as: "system" });
const run_id = required("GW_RUN");
const { lease_epoch } = await kernel.call("run.get", { run_id });
for (let at = Number(required("GW_FROM")); at <= Number(required("GW_TO")); at += 1)
  await kernel.call("ledger.append_stream_event", { run_id, lease_epoch, text: `${at} ` });
kernel.close();
