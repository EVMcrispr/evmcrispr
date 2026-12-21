import { exposeEvmlWorker } from "@evmcrispr/core/worker";
import { applyBrowserUrlPolicy } from "../config/browserSafeUrl";
import { workerTag } from "./worker-tag";

applyBrowserUrlPolicy();
// Core waits for exposeEvmlWorker's ready message before posting any request.
self.onmessage = ({
  data,
}: MessageEvent<{ frames?: Parameters<typeof workerTag>[0] }>) => {
  self.onmessage = null;
  workerTag(data.frames)
    .then(exposeEvmlWorker)
    .catch(() => {
      setTimeout(() => {
        throw Error("Worker configuration failed");
      });
    });
};
