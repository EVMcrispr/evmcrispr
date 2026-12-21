import type { LocalFrameAdapter } from "@evmcrispr/module-frames";

// Replaced by the main Vite pipeline only for an operator-configured build.
export const frameFactory: (() => Promise<LocalFrameAdapter>) | undefined =
  undefined;
