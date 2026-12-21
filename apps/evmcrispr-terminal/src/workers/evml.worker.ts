import { exposeEvmlWorker } from "@evmcrispr/core/worker";
import type { FrameConfig } from "@evmcrispr/module-frames";
import { applyBrowserUrlPolicy } from "../config/browserSafeUrl";
import { workerTag } from "./worker-tag";

applyBrowserUrlPolicy();
// Core waits for exposeEvmlWorker's ready message before posting any request.
self.onmessage = ({ data }: MessageEvent<{ frames?: FrameConfig }>) => {
  self.onmessage = null;
  workerTag(data.frames)
    .then(exposeEvmlWorker)
    .catch(() => {
      setTimeout(() => {
        throw Error("Worker configuration failed");
      });
    });
};
