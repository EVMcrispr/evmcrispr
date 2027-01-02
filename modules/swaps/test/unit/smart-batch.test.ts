import { describe, expect, it } from "bun:test";
import { createEvml, Interpreter } from "@evmcrispr/core";
import type { SmartBatchAction } from "@evmcrispr/sdk/host";
import type { Address, Hex } from "viem";
import {
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  parseAbi,
  parseAbiParameters,
  toFunctionSelector,
} from "viem";
import Swaps from "../../src";
import {
  HONEYSWAP,
  SUSHISWAP_V2,
  UNISWAP_V2,
  UNISWAP_V3,
} from "../../src/addresses";

const account = "0x1111111111111111111111111111111111111111";
const token = "0x2222222222222222222222222222222222222222";
const other = "0x3333333333333333333333333333333333333333";
const V2_POOL = "0x4444444444444444444444444444444444444444";
const V3_POOL = "0x5555555555555555555555555555555555555555";

const multicallAbi = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) payable returns (Result[] returnData)",
]);
const word = (type: string, value: unknown) =>
  encodeAbiParameters(parseAbiParameters(type), [value]);

/** A chain with one V2 pair (of `factory`) and one V3 pool of Uniswap's,
 *  both trading `token` for `other`, and every V4 pool initialised. */
function answer(factory: Address, to: Address, data: Hex): Hex | undefined {
  const pool = to.toLowerCase();
  const selector = data.slice(0, 10);
  const is = (sig: string) => selector === toFunctionSelector(sig);
  if (is("factory()"))
    return pool === V2_POOL.toLowerCase()
      ? word("address", factory)
      : pool === V3_POOL.toLowerCase()
        ? word("address", UNISWAP_V3[1].factory)
        : undefined;
  if (is("token0()")) return word("address", token);
  if (is("token1()")) return word("address", other);
  if (is("fee()"))
    return pool === V3_POOL.toLowerCase() ? word("uint24", 3000) : undefined;
  if (is("getPair(address,address)")) return word("address", V2_POOL);
  if (is("getPool(address,address,uint24)")) return word("address", V3_POOL);
  if (is("extsload(bytes32)")) return word("uint256", 2n ** 96n);
  return undefined;
}

const tag = createEvml().use(Swaps);
const compile = async (body: string, chainId = 1, factory?: Address) =>
  (
    await new Interpreter(tag.registry, {
      account,
      chainId,
      transports: {
        [chainId]: custom({
          request: async ({ method, params }) => {
            if (method === "eth_chainId") return `0x${chainId.toString(16)}`;
            if (method === "eth_getBlockByNumber")
              return {
                number: "0x10",
                hash: `0x${"ab".repeat(32)}`,
                timestamp: "0x65000000",
              };
            if (method === "eth_getCode") return "0x6000";
            if (method === "eth_call") {
              const { to, data } = (params as any)[0];
              const pairFactory =
                factory ?? (UNISWAP_V2[chainId] ?? HONEYSWAP[chainId]).factory;
              if (
                data.startsWith(
                  toFunctionSelector("aggregate3((address,bool,bytes)[])"),
                )
              ) {
                const { args } = decodeFunctionData({
                  abi: multicallAbi,
                  data,
                });
                return encodeFunctionResult({
                  abi: multicallAbi,
                  functionName: "aggregate3",
                  result: args[0].map((call) => {
                    const result = answer(
                      pairFactory,
                      call.target,
                      call.callData,
                    );
                    return { success: !!result, returnData: result ?? "0x" };
                  }),
                });
              }
              const result = answer(pairFactory, to, data);
              if (result) return result;
            }
            throw new Error(`Unexpected quote/RPC: ${method}`);
          },
        }),
      },
    }).interpret(`load swaps\nbatch !(\n${body}\n)`)
  )[0] as SmartBatchAction;

const V4_HOP = `[out:${other} fee:3000 tickSpacing:60]`;

describe("smart swap builders", () => {
  for (const command of ["wrap", "unwrap"]) {
    it(`requires a positive ${command} amount`, async () => {
      for (const amount of [-1, 0])
        await expect(compile(`swaps:${command} ${amount}`)).rejects.toThrow(
          "greater than zero",
        );
      const live = await compile(
        `swaps:${command} @balance!(${token} @sender)`,
      );
      expect(live.plan.steps.at(-1)?.kind).toBe("composable");
    });

    it(`refuses to ${command} on an unrecognized network`, async () => {
      const runner = new Interpreter(tag.registry, {
        account,
        chainId: 31337,
        transports: { 31337: custom({ request: async () => "0x7a69" }) },
      });
      await expect(
        runner.interpret(`load swaps\nswaps:${command} 1`),
      ).rejects.toThrow("no wrapped-native token");
    });
  }
  for (const [source, via, chainId, factory] of [
    ["uniswap-v2", `[[pool:${V2_POOL}]]`, 1, UNISWAP_V2[1].factory],
    ["sushiswap-v2", `[[pool:${V2_POOL}]]`, 1, SUSHISWAP_V2[1].factory],
    ["honeyswap", `[[pool:${V2_POOL}]]`, 100, HONEYSWAP[100].factory],
    ["uniswap-v3", `[[pool:${V3_POOL}]]`, 1, undefined],
    ["uniswap-v4", `[${V4_HOP}]`, 1, undefined],
  ] as const) {
    for (const command of ["swap", "swap-to"])
      it(`${source} ${command} compiles runtime amounts and recipients on a route given with --via`, async () => {
        const bound = command === "swap" ? "min" : "max";
        const [from, to] = command === "swap" ? [token, other] : [other, token];
        const action = await compile(
          `exec ${token} "f() returns (uint256,address)" -> [$amount $recipient]\nswaps:${command} $amount ${from} ${command === "swap" ? "to" : "from"} ${to} --${bound} $amount --to $recipient --via ${via} --deadline 9999999999 --no-approve true`,
          chainId,
          factory,
        );
        expect(action.plan.steps.length).toBeGreaterThan(1);
        expect(structuredClone(action)).toEqual(action);
        expect(action.plan.steps.at(-1)?.kind).toBe("composable");
      });
  }

  it("requires a route given with --via for runtime amounts", async () => {
    await expect(
      compile(
        `swaps:swap @balance!(${token} @sender) ${token} to ${other} --min 1 --deadline 9999999999`,
      ),
    ).rejects.toThrow("needs --via");
  });

  it("requires explicit bounds for runtime amounts", async () => {
    await expect(
      compile(
        `swaps:swap @balance!(${token} @sender) ${token} to ${other} --via [[pool:${V3_POOL}]] --deadline 9999999999`,
      ),
    ).rejects.toThrow("explicit --min");
  });
});
