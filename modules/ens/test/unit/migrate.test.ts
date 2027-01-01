import { describe, expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import {
  custom,
  encodeFunctionResult,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import Ens from "../../src";
import { registryAbi, V2_STATUS } from "../../src/ethRegistry";

const tag = createEvml().use(Ens);
const getState = registryAbi.find(
  (item) => item.type === "function" && item.name === "getState",
) as any;

/** Migrates alice.eth where ENSv2 has it at `status`. */
const migrate = (name: string, status: number) =>
  new Interpreter(tag.registry, {
    account: "0x1111111111111111111111111111111111111111",
    chainId: 1,
    transports: {
      1: custom({
        request: async ({ method, params }) => {
          if (method === "eth_getBlockByNumber")
            return {
              number: "0x10",
              hash: `0x${"ab".repeat(32)}`,
              timestamp: "0x65000000",
            };
          const data = (params as any)?.[0]?.data as string | undefined;
          if (!data?.startsWith(toFunctionSelector(getState)))
            throw new Error(`asked further: ${method}`);
          return encodeFunctionResult({
            abi: [getState],
            functionName: "getState",
            result: {
              status,
              expiry: 0n,
              latestOwner: zeroAddress,
              tokenId: 0n,
              resource: 0n,
            },
          } as any);
        },
      }),
    },
  }).interpret(`load ens\nens:migrate ${name}`);

describe("Ens > commands > migrate, what it refuses", () => {
  it("a name that is not on ENS v1 any more, or never was", async () => {
    await expect(migrate("alice.eth", V2_STATUS.REGISTERED)).rejects.toThrow(
      "alice.eth is already on ENSv2",
    );
    await expect(migrate("alice.eth", V2_STATUS.AVAILABLE)).rejects.toThrow(
      "alice.eth is not registered on ENS v1",
    );
    // One that is there is looked up on ENS v1 next.
    await expect(migrate("alice.eth", V2_STATUS.RESERVED)).rejects.toThrow(
      "asked further",
    );
  });

  it("a subname, or a name of another ending", async () => {
    for (const name of ["sub.alice.eth", "alice.xyz"])
      await expect(migrate(name, V2_STATUS.RESERVED)).rejects.toThrow(
        "is not a .eth name",
      );
  });
});
