import "../../setup";
import { expect } from "@evmcrispr/test-utils";
import { describeHelper } from "@evmcrispr/test-utils/evml";
import { isAddressEqual } from "viem";
import { helpers } from "../../../src/_generated";
import { eezBaseAbi } from "../../../src/abis";
import { EEZ_CHAINS } from "../../../src/constants";
import { devnet, L1_ID, L2_ID, L2_ROLLUP_ID, l1 } from "../../devnet";

const DEAD = "0x000000000000000000000000000000000000dEaD";

const onChain = (rollupId: bigint) =>
  l1.readContract({
    address: EEZ_CHAINS[L1_ID].registry,
    abi: eezBaseAbi,
    functionName: "computeCrossChainProxyAddress",
    args: [DEAD, rollupId],
  });

describeHelper(
  "@eez:proxy",
  {
    module: "eez",
    skip: !devnet,
    preamble: "switch gnosisChiado",
    cases: [
      {
        name: "resolves the proxy of a rollup contract on L1",
        input: `@eez:proxy(chiadoX ${DEAD})`,
        validate: async (result) => {
          expect(isAddressEqual(result, await onChain(L2_ROLLUP_ID))).to.be
            .true;
        },
      },
      {
        name: "accepts the chain id too",
        input: `@eez:proxy(${L2_ID} ${DEAD})`,
        validate: async (result) => {
          expect(isAddressEqual(result, await onChain(L2_ROLLUP_ID))).to.be
            .true;
        },
      },
      {
        name: "accepts an explicit rollup id",
        input: `@eez:proxy(5 ${DEAD})`,
        validate: async (result) => {
          expect(isAddressEqual(result, await onChain(5n))).to.be.true;
        },
      },
    ],
    errorCases: [
      {
        name: "refuses the current chain's own rollup id",
        input: `@eez:proxy(gnosisChiado ${DEAD})`,
        error: "itself",
      },
    ],
    docCases: [
      {
        description:
          "Resolve where a rollup contract is reachable from L1, e.g. to pass it to another contract",
        code: "switch gnosisChiado\nprint @eez:proxy(chiadoX 0x000000000000000000000000000000000000dEaD)",
        preamble: "load eez",
      },
    ],
  },
  helpers.proxy.argDefs,
);
