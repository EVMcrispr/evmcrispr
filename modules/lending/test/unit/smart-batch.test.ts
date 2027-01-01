import { describe, expect, it } from "bun:test";
import { getEncodedCall, type TransactionAction } from "@evmcrispr/sdk";
import { rawParam, runtimeValue, toWord } from "@evmcrispr/sdk/onchain";
import type { Address } from "viem";
import type Lending from "../../src";
import { makeAaveStyleAdapter } from "../../src/adapters/aave-like/factory";
import { baseTokenOf } from "../../src/adapters/compound-v3/market";
import { ADAPTERS } from "../../src/adapters/registry";

const from = "0x1111111111111111111111111111111111111111";
const token = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const amount = runtimeValue(
  rawParam(toWord(7n)),
  { type: "uint256" },
  `0x${"12".repeat(32)}`,
);
const to = runtimeValue(
  rawParam(toWord(BigInt(from))),
  { type: "address" },
  amount.batchId,
);
const module = {
  getClient: async () => ({
    readContract: async (r: { functionName: string }) => {
      if (["getPool", "getPriceOracle"].includes(r.functionName)) return from;
      if (r.functionName === "baseToken") return token;
      if (r.functionName === "balanceOf") return 7n;
      if (r.functionName === "getAssetInfoByAddress") return { asset: from };
      if (r.functionName === "getReserveData")
        return { aTokenAddress: from, variableDebtTokenAddress: from };
      throw Error(`Unexpected read: ${r.functionName}`);
    },
  }),
  context: { modules: [] },
} as unknown as Lending;
describe("smart lending adapters", () => {
  it("uses the current fork's pool for reserve checks, approvals and calls", async () => {
    const adapter = makeAaveStyleAdapter("Rotating", { 1: from });
    let pool: Address = from;
    const checked: string[] = [];
    let reads = 0;
    const market = {
      getClient: async () => ({
        readContract: async (req: {
          address: string;
          functionName: string;
        }) => {
          if (req.functionName === "getPool") {
            reads++;
            return pool;
          }
          if (req.functionName === "getPriceOracle") return from;
          if (req.functionName === "getReserveData") {
            checked.push(req.address);
            return { aTokenAddress: from };
          }
          throw Error(req.functionName);
        },
      }),
    } as unknown as Lending;
    const plan = () =>
      adapter.buildSupply(market, {
        chainId: 1,
        token,
        amount: 7n,
        from,
        to: from,
        onBehalfOf: from,
      });
    expect((await plan()).approvalTarget).toBe(from);
    pool = "0x2222222222222222222222222222222222222222";
    const next = await plan();
    expect(next.approvalTarget).toBe(pool);
    expect((next.actions[0] as TransactionAction).to).toBe(pool);
    expect(checked).toEqual([from, pool]);
    expect(reads).toBe(2);
    pool = "0x0000000000000000000000000000000000000000";
    await expect(plan()).rejects.toThrow(/pool/i);
  });

  it("does not reuse a simulated Compound base token in another client", async () => {
    const market = (base: string) =>
      ({
        getClient: async () => ({ readContract: async () => base }),
      }) as unknown as Lending;
    expect(await baseTokenOf(market(token), from)).toBe(token);
    expect(await baseTokenOf(market(from), from)).toBe(from);
  });

  for (const adapter of Object.values(ADAPTERS))
    for (const method of [
      "buildSupply",
      "buildBorrow",
      "buildWithdraw",
      "buildRepay",
    ] as const)
      it(`${adapter.name} ${method}`, async () => {
        // The base-token withdrawal needs an actual smart context to
        // guard its balance (exercised on Nexus in withdraw.test.ts).
        const collateral =
          adapter.name === "CompoundV3" && method === "buildWithdraw";
        const plan = await adapter[method](module, {
          chainId: 1,
          token: collateral ? from : token,
          amount,
          from,
          to: to as any,
          onBehalfOf:
            adapter.name === "CompoundV3" && method === "buildBorrow"
              ? from
              : (to as any),
        });
        expect(plan.actions).toHaveLength(1);
        const call = getEncodedCall(plan.actions[0] as TransactionAction)!;
        expect(call.args).toContain(amount);
        if (!(adapter.name === "CompoundV3" && method === "buildBorrow"))
          expect(call.args).toContain(to);
        const ordinary = await adapter[method](module, {
          chainId: 1,
          token,
          amount: 7n,
          from,
          to: from,
          onBehalfOf: from,
        });
        expect(
          (ordinary.actions[0] as TransactionAction).data?.startsWith("0x"),
        ).toBe(true);
      });
});
