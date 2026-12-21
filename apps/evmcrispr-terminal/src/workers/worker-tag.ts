import { createEvml } from "@evmcrispr/core";
import type { LocalFrameConfig } from "@evmcrispr/module-frames";
import { moduleEntries } from "@evmcrispr/modules";
import { isExperimentalEnabled } from "@evmcrispr/sdk/host";

/** The reader belongs to this one worker. It has only the public snapshot. */
export async function workerTag(config?: LocalFrameConfig) {
  if (!config) return createEvml().use(...moduleEntries);
  if (!isExperimentalEnabled()) throw Error("Experimental Frames disabled");
  const { localFrameReader } = await import("@evmcrispr/module-frames");
  const reader = localFrameReader(config);
  return createEvml().use(
    ...moduleEntries.map((entry) => (entry.name === "frames" ? reader : entry)),
  );
}
