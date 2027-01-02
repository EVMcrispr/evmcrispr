import { exposeEvmlWorker } from "../../../../src/worker/expose";
import { projecting } from "./projecting";

// A worker reads each chain from a URL: this one keeps its stub of a chain.
const tag = projecting();
const { transports } = tag.config;
exposeEvmlWorker(
  Object.assign(tag.with({}), {
    with: (config: object) => tag.with({ ...config, transports }),
  }),
);
