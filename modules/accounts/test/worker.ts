import { createEvml } from "@evmcrispr/core";
import { exposeEvmlWorker } from "@evmcrispr/core/worker";
import Accounts from "../src";

exposeEvmlWorker(createEvml().use(Accounts));
