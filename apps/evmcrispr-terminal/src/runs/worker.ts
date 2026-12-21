import {
  createWorkerEvml,
  type WorkerEvml,
  type WorkerLike,
} from "@evmcrispr/core/worker-client";
import { moduleEntries } from "@evmcrispr/modules";
import { isExperimentalEnabled } from "@evmcrispr/sdk/host";
import { bundlerUrls, rpcUrls } from "../config/rpc";
import { isNativeHost, type SessionHost } from "./frames";

function spawnWorker() {
  return new Worker(new URL("../workers/evml.worker.ts", import.meta.url), {
    type: "module",
  });
}

/** One worker per run. Only main-thread core receives the sender class. */
export function createRunWorker(
  host?: SessionHost,
  spawn: () => WorkerLike = spawnWorker,
  bundlers = bundlerUrls,
): WorkerEvml {
  if (host && !isExperimentalEnabled())
    throw Error("Experimental Frames disabled");
  const chainId = host ? Number(host.config.deployment.chainId) : undefined;
  return createWorkerEvml(
    () => {
      const worker = spawn();
      worker.postMessage({ frames: host?.config });
      return worker;
    },
    {
      bundlerUrls: isNativeHost(host) ? {} : bundlers,
      rpcResponseHeaders: isNativeHost(host)
        ? { 31337: { "X-Frames-Session": host.config.sessionId } }
        : undefined,
      rpcUrls:
        host && chainId
          ? {
              ...(isNativeHost(host) ? {} : rpcUrls),
              [chainId]: host.config.rpcUrl,
            }
          : rpcUrls,
      chainId,
      modules: moduleEntries.map((entry) =>
        host && entry.name === host.module.moduleName ? host.module : entry,
      ),
    },
  );
}
