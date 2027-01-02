import { describe, expect, it } from "bun:test";
import type { Address, PublicClient } from "viem";
import { maxUint256 } from "viem";
import type { Module } from "../../src/Module";
import { CORE_ADDRESS, OPERATIONS_ADDRESS } from "../../src/onchain/addresses";
import {
  type AllowanceChoice,
  allowanceOption,
  approvalsFor,
  buildApprovalActions,
  increasedAllowance,
} from "../../src/onchain/approvals";
import { withSmartCompileContext } from "../../src/onchain/smart";
import { isRuntimeValue } from "../../src/onchain/smart-types";
import type { CompileCtx } from "../../src/onchain/types";
import type { TransactionAction } from "../../src/types";
import { getEncodedCall } from "../../src/utils/encoders";
import { Num } from "../../src/utils/Num";
import { createOffchainOverlay } from "../../src/utils/offchain";
import { text } from "../../src/utils/value";

const TOKEN: Address = "0x1111111111111111111111111111111111111111";
const OWNER: Address = "0x2222222222222222222222222222222222222222";
const SPENDER: Address = "0x3333333333333333333333333333333333333333";

type Result = { status: string; result?: unknown };
const accepted: Result = { status: "success", result: true };
const refused: Result = { status: "failure" };
const returnedFalse: Result = { status: "success", result: false };

/** A token by what it answers to being approved twice, and to being asked to
 *  increase an allowance twice. */
interface Token {
  approve?: () => Result[];
  increase?: () => Result[];
}
const plain: Token = {};
const strict: Token = { approve: () => [accepted, refused] };
const increasing: Token = { increase: () => [accepted, accepted] };

/** The approvals for a spend of `needed` under an allowance of `held`, as
 *  [function, amount]. */
async function approved(
  held: bigint,
  token: Token = plain,
  {
    smart = false,
    mode = undefined as Exclude<AllowanceChoice, "keep"> | undefined,
    needed = 100n,
  } = {},
) {
  const client = {
    readContract: async () => held,
    multicall: async ({
      contracts: [{ functionName }],
    }: {
      contracts: { functionName: string }[];
    }) =>
      functionName === "approve"
        ? (token.approve?.() ?? [accepted, accepted])
        : (token.increase?.() ?? [refused, refused]),
  } as unknown as PublicClient;
  const module = {
    getClient: async () => client,
    getChainId: async () => 1,
    context: { offchain: createOffchainOverlay() },
  } as unknown as Module;
  const build = () =>
    buildApprovalActions(module, TOKEN, OWNER, SPENDER, needed, mode);
  const actions = (await (smart
    ? withSmartCompileContext(
        module,
        {
          core: CORE_ADDRESS,
          operators: OPERATIONS_ADDRESS,
          interpreters: {
            batchContext: {
              smartState: {
                plan: { salt: "0x01" },
                snapshots: new Map(),
                snapshot: async (_ctx: CompileCtx, value: unknown) => value,
              },
            },
          },
        } as unknown as CompileCtx,
        build,
      )
    : build())) as TransactionAction[];
  return {
    calls: actions.map((action) => {
      const { abi, args } = getEncodedCall(action)!;
      // What the batch computes when it runs is not known yet.
      return [
        abi.name,
        isRuntimeValue(args[1]) ? "live" : BigInt(String(args[1])),
      ];
    }),
    conditional: actions.map((action) => !!action.onlyIf),
  };
}
const calls = async (...args: Parameters<typeof approved>) =>
  (await approved(...args)).calls;

describe("SDK > buildApprovalActions", () => {
  it("adds what is spent, also to an allowance that would do", async () => {
    for (const held of [0n, 64n, 100n, 500n])
      expect(await calls(held)).toEqual([["approve", held + 100n]]);
  });

  it("uses increaseAllowance when the token has it", async () => {
    for (const held of [0n, 64n, 500n])
      for (const smart of [false, true])
        expect(await calls(held, increasing, { smart })).toEqual([
          ["increaseAllowance", 100n],
        ]);
  });

  it("does not take for it a token that only accepts the call, or cannot be asked", async () => {
    for (const increase of [
      () => [{ status: "success" }, { status: "success" }],
      () => [accepted, returnedFalse],
      () => [accepted],
      () => {
        throw new Error("no multicall on this chain");
      },
    ])
      expect(await calls(64n, { increase })).toEqual([["approve", 164n]]);
  });

  it("leaves an unlimited allowance, which nothing spends", async () => {
    for (const held of [maxUint256, maxUint256 - 5n, 2n ** 96n - 1n])
      for (const token of [plain, strict, increasing])
        expect(await calls(held, token)).toEqual([]);
  });

  it("asks for no more than there can be", async () => {
    for (const token of [plain, increasing])
      expect(await calls(64n, token, { needed: maxUint256 })).toEqual([
        ["approve", maxUint256],
      ]);
  });

  it("resets first when the token refuses to change a nonzero allowance", async () => {
    for (const approve of [
      () => [accepted, refused],
      () => [accepted, returnedFalse],
      () => [],
      () => [accepted],
      () => [accepted, accepted, accepted],
      () => {
        throw new Error("no multicall on this chain");
      },
    ]) {
      expect(await calls(64n, { approve })).toEqual([
        ["approve", 0n],
        ["approve", 164n],
      ]);
      expect(await calls(0n, { approve })).toEqual([["approve", 100n]]);
    }
  });

  it("leaves the amount and the decision to the chain in a smart batch", async () => {
    // The allowance the batch will find is not known: the one now says nothing.
    for (const held of [0n, 64n, maxUint256]) {
      expect(await approved(held, plain, { smart: true })).toEqual({
        calls: [["approve", "live"]],
        conditional: [true],
      });
      expect(await approved(held, strict, { smart: true })).toEqual({
        calls: [
          ["approve", 0n],
          ["approve", "live"],
        ],
        conditional: [true, true],
      });
      expect(
        (await approved(held, increasing, { smart: true })).conditional,
      ).toEqual([true]);
    }
  });

  it("sets the allowance when told to, whatever there was", async () => {
    const mode = "exact" as const;
    for (const token of [plain, increasing])
      for (const held of [0n, 64n, 500n, maxUint256])
        expect(await calls(held, token, { mode })).toEqual([["approve", 100n]]);
    expect(await calls(500n, strict, { mode })).toEqual([
      ["approve", 0n],
      ["approve", 100n],
    ]);
    expect(await calls(100n, plain, { mode })).toEqual([]);
    expect(await approved(100n, plain, { mode, smart: true })).toEqual({
      calls: [["approve", 100n]],
      conditional: [false],
    });
  });

  it("makes the allowance the amount that is written", async () => {
    const mode = 250n;
    for (const held of [0n, 64n, 500n, maxUint256])
      expect(await calls(held, increasing, { mode })).toEqual([
        ["approve", 250n],
      ]);
    expect(await calls(64n, strict, { mode })).toEqual([
      ["approve", 0n],
      ["approve", 250n],
    ]);
    expect(await calls(250n, plain, { mode })).toEqual([]);
    expect(await approved(0n, plain, { mode, smart: true })).toEqual({
      calls: [["approve", 250n]],
      conditional: [false],
    });
    for (const smart of [false, true])
      await expect(
        approved(0n, plain, { mode, smart, needed: 251n }),
      ).rejects.toThrow("--allowance is less than what this line spends");
  });

  it("makes the allowance unlimited, unless it is", async () => {
    const mode = "unlimited" as const;
    for (const held of [0n, 64n])
      expect(await calls(held, increasing, { mode })).toEqual([
        ["approve", maxUint256],
      ]);
    for (const held of [maxUint256, maxUint256 - 5n, 2n ** 96n - 1n])
      expect(await calls(held, strict, { mode })).toEqual([]);
    expect(await approved(0n, strict, { mode, smart: true })).toEqual({
      calls: [
        ["approve", 0n],
        ["approve", maxUint256],
      ],
      conditional: [true, true],
    });
  });
});

describe("SDK > --allowance", () => {
  const module = {
    getClient: async () => ({
      readContract: async () => 7n,
      multicall: async () => [accepted, accepted],
    }),
    getChainId: async () => 1,
    context: { offchain: createOffchainOverlay() },
  } as unknown as Module;

  it("is a word or an amount", () => {
    expect(allowanceOption({}, module)).toBe("increase");
    for (const word of ["increase", "exact", "unlimited", "keep"] as const)
      expect(allowanceOption({ allowance: text(word) }, module)).toBe(word);
    expect(allowanceOption({ allowance: Num(500) }, module)).toBe(500n);
    expect(
      allowanceOption({ allowance: Num.fromBigInt(maxUint256) }, module),
    ).toBe("unlimited");
    for (const word of ["none", "max"])
      expect(() => allowanceOption({ allowance: text(word) }, module)).toThrow(
        `--allowance must be increase, exact, unlimited, keep or an amount, got ${word}`,
      );
    expect(() => allowanceOption({ allowance: Num(0) }, module)).toThrow(
      "--allowance must be greater than zero",
    );
  });

  it("takes the words of a command that spends nothing", () => {
    const words = ["unlimited", "keep"] as const;
    expect(allowanceOption({}, module, { words })).toBe("unlimited");
    expect(() =>
      allowanceOption({ allowance: text("exact") }, module, { words }),
    ).toThrow("--allowance must be unlimited, keep or an amount, got exact");
  });

  it("accepts --no-approve where it was, but not both", () => {
    expect(allowanceOption({ "no-approve": true }, module)).toBe("keep");
    expect(allowanceOption({ "no-approve": false }, module)).toBe("increase");
    expect(() =>
      allowanceOption({ "no-approve": true, allowance: text("exact") }, module),
    ).toThrow("cannot combine --allowance and --no-approve");
  });

  it("decides the approvals of a command", async () => {
    const needed = { token: TOKEN, owner: OWNER, spender: SPENDER, amount: 5n };
    const names = async (allowance: unknown) =>
      (
        (await approvalsFor(module, needed, {
          allowance,
        })) as TransactionAction[]
      ).map((action) => getEncodedCall(action)!.abi.name);
    expect(await names(text("increase"))).toEqual(["increaseAllowance"]);
    for (const set of [text("exact"), text("unlimited"), Num(9)])
      expect(await names(set)).toEqual(["approve"]);
    expect(await names(text("keep"))).toEqual([]);
  });
});

it("adds to any allowance up to the most its contract takes", async () => {
  const added = (held: bigint, amount: bigint) =>
    increasedAllowance({} as Module, held, amount, 1000n);
  expect(await added(40n, 100n)).toBe(140n);
  expect(await added(950n, 100n)).toBe(1000n);
  expect(await added(1000n, 100n)).toBe(1000n);
});
