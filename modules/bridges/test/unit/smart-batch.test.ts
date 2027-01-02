import { describe, expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import type { SmartBatchAction } from "@evmcrispr/sdk/host";
import {
  custom,
  encodeAbiParameters,
  parseAbiParameters,
  toFunctionSelector,
} from "viem";
import Bridges from "../../src";

const account = "0x1111111111111111111111111111111111111111";
const token = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const unknown = "0x2222222222222222222222222222222222222222";
const tag = createEvml().use(Bridges);
const runner = (quote?: { sent: bigint; received: bigint; minimum?: bigint }) =>
  new Interpreter(tag.registry, {
    account,
    chainId: 1,
    transports: {
      1: custom({
        request: async ({ method, params }) => {
          if (method === "eth_chainId") return "0x1";
          if (method === "eth_getBlockByNumber")
            return {
              number: "0x10",
              hash: `0x${"ab".repeat(32)}`,
              timestamp: "0x65000000",
            };
          if (method === "eth_call") {
            const data = (params as any)[0].data as string;
            if (quote) {
              const tuple =
                "(uint32,bytes32,uint256,uint256,bytes,bytes,bytes)";
              if (data.startsWith(toFunctionSelector(`quoteOFT(${tuple})`))) {
                quote.minimum = BigInt(
                  `0x${data.slice(10 + 64 * 4, 10 + 64 * 5)}`,
                );
                return encodeAbiParameters(
                  parseAbiParameters(
                    "(uint256,uint256),(int256,string)[],(uint256,uint256)",
                  ),
                  [[1n, 10000n], [], [quote.sent, quote.received]],
                );
              }
              if (
                data.startsWith(toFunctionSelector(`quoteSend(${tuple},bool)`))
              )
                return encodeAbiParameters(
                  parseAbiParameters("(uint256,uint256)"),
                  [[1n, 0n]],
                );
              if (data.startsWith(toFunctionSelector("balanceOf(address)")))
                return encodeAbiParameters(parseAbiParameters("uint256"), [
                  1000n,
                ]);
              if (data.startsWith(toFunctionSelector("symbol()")))
                return encodeAbiParameters(parseAbiParameters("string"), [
                  "TOK",
                ]);
              if (data.startsWith(toFunctionSelector("decimals()")))
                return encodeAbiParameters(parseAbiParameters("uint8"), [0]);
            }
            if (data.startsWith(toFunctionSelector("oftVersion()")))
              return encodeAbiParameters(parseAbiParameters("bytes4,uint64"), [
                "0x02e49c2c",
                1n,
              ]);
            if (data.startsWith(toFunctionSelector("token()")))
              return encodeAbiParameters(parseAbiParameters("address"), [
                unknown,
              ]);
            if (data.startsWith(toFunctionSelector("approvalRequired()")))
              return encodeAbiParameters(parseAbiParameters("bool"), [true]);
          }
          throw Error(`Unexpected off-chain quote/read: ${method}`);
        },
      }),
    },
  });

const compile = async (body: string) =>
  (
    await runner().interpret(
      `load bridges\nbatch !(\nexec ${unknown} "seed() returns (uint256,address)" -> [$amount $recipient]\n${body}\n)`,
    )
  )[0] as SmartBatchAction;
describe("smart bridge source calls", () => {
  for (const venue of ["CCTPv2", "NativeBridge", "CCIP", "LayerZero"])
    it(`${venue} preserves runtime inputs and resolves fees in order`, async () => {
      const asset =
        venue === "NativeBridge"
          ? "0x0000000000000000000000000000000000000000"
          : venue === "LayerZero"
            ? unknown
            : token;
      const action = await compile(
        `bridges:bridge $amount ${asset} to 10 --receiver $recipient --using ${venue} --no-approve true --max-fee 100`,
      );
      expect(action.plan.steps.length).toBeGreaterThan(1);
      expect(action.plan.steps.at(-1)?.kind).toBe("composable");
      expect(structuredClone(action)).toEqual(action);
    });
  it("rejects a negative fee limit even for a fee-free adapter", async () => {
    await expect(
      compile(
        `bridges:bridge $amount ${token} to 10 --using CCTPv2 --max-fee -1`,
      ),
    ).rejects.toThrow("--max-fee must be");
  });
  it("keeps external quote inputs concrete", async () => {
    await expect(
      compile(`bridges:bridge $amount ${token} to 10 --using Across`),
    ).rejects.toThrow("build-time external quote");
  });
  it("rejects unsupported native lane recipient changes", async () => {
    await expect(
      compile(
        `bridges:bridge $amount 0x0000000000000000000000000000000000000000 to 42161 --receiver $recipient --using NativeBridge`,
      ),
    ).rejects.toThrow();
  });
});

describe("plain LayerZero quotes", () => {
  const script = (max: bigint) => `load bridges
batch (
  exec ${unknown} "seed()"
  bridges:bridge 100 ${unknown} to 10 --using LayerZero --no-approve true --max-fee ${max}
)`;

  it("enforces the token fee after an earlier call in the same batch", async () => {
    await expect(
      runner({ sent: 100n, received: 90n }).interpret(script(9n)),
    ).rejects.toThrow("LayerZero charges");
  });

  it("probes without a minimum so an OFT can quote its fee", async () => {
    const quote = { sent: 100n, received: 90n, minimum: -1n };
    await runner(quote).interpret(script(10n));
    expect(quote.minimum).toBe(0n);
  });

  it("refuses a send that rounds to zero", async () => {
    await expect(
      runner({ sent: 0n, received: 0n }).interpret(script(0n)),
    ).rejects.toThrow("LayerZero would deliver zero");
  });
});
