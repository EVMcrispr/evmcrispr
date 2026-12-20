import "../../setup";
import { describe, expect, it } from "bun:test";
import {
  defineAction,
  defineCommand,
  defineModule,
  type Module,
  passOn,
} from "@evmcrispr/sdk";
import { getPublicClient } from "@evmcrispr/test-utils";
import { createInterpreter, evml } from "@evmcrispr/test-utils/evml";
import { getForkBlockNumber } from "../../../../../scripts/anvil-config";

const FORK_BLOCK_NUMBER = await getForkBlockNumber();

// Keep the backend check independent of any deployed account. The same
// fixture can also hand the fork an action saved by an obsolete host.
const probe = defineAction("testaction", "probe", {
  describe: () => ({
    title: "Test probe",
    detail: "",
    meta: "",
    steps: [],
    notes: [],
  }),
  async send() {
    throw Error("Unexpected send");
  },
  async simulate() {
    throw Error("Unexpected simulation");
  },
});
const emit = defineCommand<Module>({
  name: "emit",
  description: "Return a module action.",
  args: [{ name: "kind", type: "string", description: "Action kind" }],
  async run(module, { kind }) {
    const action = probe.create({
      chainId: await module.getChainId(),
      from: await module.getSender(),
      data: {},
    });
    return passOn([
      kind === "stale"
        ? { ...action, module: "frames", kind: "frame" }
        : action,
    ]);
  },
});
evml.use(
  class TestAction extends defineModule({
    name: "testaction",
    commands: {
      emit: {
        load: async () => ({ default: emit }),
        description: "Return a module action.",
      },
    },
  }) {},
);

function fork(options: string, command: string) {
  return createInterpreter(
    `load sim
load frames
load testaction
sim:fork ${options} (
  ${command}
)`,
    getPublicClient(),
  ).interpret();
}

it("names the module action and explains which backends can run it", async () => {
  await expect(fork("--using anvil", "testaction:emit probe")).rejects.toThrow(
    /"Test probe" \(a probe action of the testaction module\) only on an in-process backend/,
  );
}, 120000);

for (const backend of ["anvil", "ethereumjs", "revm"]) {
  const options =
    backend === "anvil"
      ? "--using anvil"
      : `--using ${backend} --block-number ${FORK_BLOCK_NUMBER}`;
  describe(`Sim > frame transaction inside fork – ${backend}`, () => {
    it("refuses a stale frames action before simulation", async () => {
      await expect(fork(options, "testaction:emit stale")).rejects.toThrow(
        /cannot simulate .*frame action of the frames module/,
      );
    }, 120000);
    it("refuses an unconfigured account before evaluating its calls", async () => {
      await expect(
        fork(
          options,
          `frames:tx --account @me --gas 100000 --max-fee 1000000000000000 --max-priority-fee-per-gas 1 (
  send @me --value 1
)`,
        ),
      ).rejects.toThrow(/configured account profile/);
    }, 120000);
  });
}
