import "../setup";
import { describe, expect, it } from "bun:test";
import type { Module } from "@evmcrispr/sdk";
import {
  type Address,
  createPublicClient,
  custom,
  encodeErrorResult,
  type Hex,
  pad,
  parseAbi,
  RpcRequestError,
  toHex,
} from "viem";
import { arbitrum, mainnet } from "viem/chains";
import ccip from "../../src/adapters/ccip";
import { CCIP_ROUTER, CCIP_SELECTORS } from "../../src/addresses";

const ON_RAMP: Address = "0x1111111111111111111111111111111111111111";
const STRANGER: Address = "0x2222222222222222222222222222222222222222";

describe("a CCIP message found in a receipt", () => {
  const asked: { to: Address }[] = [];
  const module = (answer: () => Promise<Hex>) =>
    ({
      getClient: async () =>
        createPublicClient({
          transport: custom(
            {
              request: async ({ params }) => {
                asked.push(params[0]);
                return answer();
              },
            },
            { retryCount: 0 },
          ),
        }),
    }) as unknown as Module;
  const lane = module(async () => pad(ON_RAMP));
  const [, { topic }] = ccip.relay.events(mainnet.id);
  const sent = (address: Address, to: number = arbitrum.id) => ({
    address,
    topics: [topic, pad(toHex(CCIP_SELECTORS[to]))],
    data: "0x" as const,
  });
  const recognize = (from: Module, log: ReturnType<typeof sent>) =>
    ccip.relay.recognize(from, log, { srcChainId: mainnet.id, txLogs: [log] });

  it("is one when the lane's own OnRamp logged it", async () => {
    asked.length = 0;
    expect(await recognize(lane, sent(ON_RAMP))).toMatchObject({
      dstChainId: arbitrum.id,
    });
    expect(asked[0].to.toLowerCase()).toBe(
      CCIP_ROUTER[mainnet.id].toLowerCase(),
    );
  });

  it("is none when another contract did", async () => {
    expect(await recognize(lane, sent(STRANGER))).toBeUndefined();
  });

  it("is none when it says it goes to the chain it is on", async () => {
    expect(await recognize(lane, sent(ON_RAMP, mainnet.id))).toBeUndefined();
  });

  it("is none when the router has no such lane, and unknown when it cannot be asked", async () => {
    const none = module(async () => {
      throw new RpcRequestError({
        body: {},
        error: {
          code: 3,
          message: "execution reverted",
          data: encodeErrorResult({
            abi: parseAbi(["error UnsupportedDestinationChain(uint64)"]),
            args: [1n],
          }),
        } as never,
        url: "http://node",
      });
    });
    expect(await recognize(none, sent(ON_RAMP))).toBeUndefined();
    const down = module(async () => {
      throw new RpcRequestError({
        body: {},
        error: { code: -32005, message: "limit exceeded" },
        url: "http://node",
      });
    });
    await expect(recognize(down, sent(ON_RAMP))).rejects.toThrow(
      "limit exceeded",
    );
  });
});
