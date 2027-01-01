import { describe, expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import type { SmartBatchAction } from "@evmcrispr/sdk/host";
import {
  custom,
  encodeAbiParameters,
  type Hex,
  http,
  parseAbiParameters,
  toFunctionSelector,
} from "viem";
import Sim from "../../../sim/src";
import { stubNode } from "../../../sim/test/fixtures/stub-node";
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
        `bridges:bridge $amount ${asset} to 10 --receiver $recipient --using ${venue} --no-approve true --max-fee 100 --async true`,
      );
      expect(action.plan.steps.length).toBeGreaterThan(1);
      expect(action.plan.steps.at(-1)?.kind).toBe("composable");
      expect(structuredClone(action)).toEqual(action);
    });
  it("rejects a negative fee limit even for a fee-free adapter", async () => {
    await expect(
      compile(
        `bridges:bridge $amount ${token} to 10 --using CCTPv2 --max-fee -1 --async true`,
      ),
    ).rejects.toThrow("--max-fee must be");
  });
  it("keeps external quote inputs concrete", async () => {
    await expect(
      compile(
        `bridges:bridge $amount ${token} to 10 --using Across --async true`,
      ),
    ).rejects.toThrow("build-time external quote");
  });
  it("rejects unsupported native lane recipient changes", async () => {
    await expect(
      compile(
        `bridges:bridge $amount 0x0000000000000000000000000000000000000000 to 42161 --receiver $recipient --using NativeBridge --async true`,
      ),
    ).rejects.toThrow();
  });
});

/** A contract that answers each call with the data given for its selector. */
const answering = (answers: Record<string, Hex>): Hex => {
  const entries = Object.entries(answers);
  const jumps = entries.length * 15 + 2;
  const word = (n: number) => n.toString(16).padStart(4, "0");
  let offset = jumps + entries.length * 14;
  let dispatch = "";
  let bodies = "";
  let data = "";
  entries.forEach(([selector, answer], i) => {
    const size = (answer.length - 2) / 2;
    // calldataload(0) >> 224 == selector ? jump to its body
    dispatch += `5f3560e01c63${selector.slice(2)}1461${word(jumps + i * 14)}57`;
    bodies += `5b61${word(size)}61${word(offset)}5f3961${word(size)}5ff3`;
    data += answer.slice(2);
    offset += size;
  });
  return `0x${dispatch}5f00${bodies}${data}`;
};

describe("plain LayerZero quotes", () => {
  const bridge = (max: bigint) =>
    `bridges:bridge 100 ${unknown} to 10 --using LayerZero --no-approve true --max-fee ${max} --async true`;
  const script = (max: bigint) => `load bridges\n${bridge(max)}`;

  it("enforces the token fee after an earlier call in the same batch", async () => {
    const tuple = "(uint32,bytes32,uint256,uint256,bytes,bytes,bytes)";
    const of = (signature: string, types: string, values: unknown[]) => [
      toFunctionSelector(signature),
      encodeAbiParameters(parseAbiParameters(types), values as never),
    ];
    const node = stubNode({
      [account]: { balance: 10n ** 18n },
      [unknown]: {
        code: answering(
          Object.fromEntries([
            of("seed()", "uint256", [1n]),
            of(
              `quoteOFT(${tuple})`,
              "(uint256,uint256),(int256,string)[],(uint256,uint256)",
              [[1n, 10000n], [], [100n, 90n]],
            ),
            of(`quoteSend(${tuple},bool)`, "(uint256,uint256)", [[1n, 0n]]),
            of("balanceOf(address)", "uint256", [1000n]),
            of("symbol()", "string", ["TOK"]),
            of("decimals()", "uint8", [0]),
            of("oftVersion()", "bytes4,uint64", ["0x02e49c2c", 1n]),
            of("token()", "address", [unknown]),
            of("approvalRequired()", "bool", [true]),
          ]),
        ),
      },
    });
    try {
      const forked = new Interpreter(
        createEvml().use(Bridges).use(Sim).registry,
        {
          account,
          chainId: 1,
          transports: { 1: http(node.url) },
        },
      );
      await expect(
        forked.interpret(
          `load bridges\nbatch (\nexec ${unknown} "seed()"\n${bridge(9n)}\n)`,
        ),
      ).rejects.toThrow("LayerZero charges");
    } finally {
      node.stop();
    }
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
