import type { NativeAdapter } from "@evmcrispr/module-accounts";
import type { FrameAdapter } from "@evmcrispr/module-frames";

// Replaced by the main Vite pipeline only for an operator-configured build.
export const frameFactory:
  | (() => Promise<FrameAdapter | NativeAdapter>)
  | undefined = undefined;
