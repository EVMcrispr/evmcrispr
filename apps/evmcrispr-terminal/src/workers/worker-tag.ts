import { createEvml } from "@evmcrispr/core";
import type { NativeConfig } from "@evmcrispr/module-accounts";
import type { FrameConfig } from "@evmcrispr/module-frames";
import { moduleEntries } from "@evmcrispr/modules";
import { isExperimentalEnabled } from "@evmcrispr/sdk/host";

/** The reader belongs to this one worker. It has only the public snapshot. */
export async function workerTag(config?: FrameConfig | NativeConfig) {
  if (!config) return createEvml().use(...moduleEntries);
  if (!isExperimentalEnabled()) throw Error("Experimental Frames disabled");
  const reader =
    "sessionId" in config
      ? (await import("@evmcrispr/module-accounts")).nativeReader(config)
      : (await import("@evmcrispr/module-frames")).frameReader(config);
  return createEvml().use(
    ...moduleEntries.map((entry) =>
      entry.name === reader.moduleName ? reader : entry,
    ),
  );
}
