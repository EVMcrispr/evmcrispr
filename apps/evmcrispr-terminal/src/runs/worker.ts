import {
  createWorkerEvml,
  type WorkerEvml,
  type WorkerLike,
} from "@evmcrispr/core/worker-client";
import type { LocalFrameHost } from "@evmcrispr/module-frames";
import { moduleEntries } from "@evmcrispr/modules";
import { isExperimentalEnabled } from "@evmcrispr/sdk/host";
import { bundlerUrls, rpcUrls } from "../config/rpc";

function spawnWorker() {
  return new Worker(new URL("../workers/evml.worker.ts", import.meta.url), {
    type: "module",
  });
}

/** One worker per run. Only main-thread core receives the sender class. */
export function createRunWorker(
  host?: LocalFrameHost,
  spawn: () => WorkerLike = spawnWorker,
  bundlers = bundlerUrls,
): WorkerEvml {
  if (host && !isExperimentalEnabled())
    throw Error("Experimental Frames disabled");
  return createWorkerEvml(
    () => {
      const worker = spawn();
      worker.postMessage({ frames: host?.config });
      return worker;
    },
    {
      bundlerUrls: bundlers,
      rpcUrls: host ? { ...rpcUrls, 31337: host.config.rpcUrl } : rpcUrls,
      chainId: host ? 31337 : undefined,
      modules: moduleEntries.map((entry) =>
        host && entry.name === "frames" ? host.module : entry,
      ),
    },
  );
}
