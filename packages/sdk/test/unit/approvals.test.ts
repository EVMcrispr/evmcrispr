import { describe, expect, it } from "bun:test";
import type { Address, PublicClient } from "viem";
import { decodeFunctionData, erc20Abi } from "viem";
import type { Module } from "../../src/Module";
import { CORE_ADDRESS, OPERATIONS_ADDRESS } from "../../src/onchain/addresses";
import { buildApprovalActions } from "../../src/onchain/approvals";
import { withSmartCompileContext } from "../../src/onchain/smart";
import type { CompileCtx } from "../../src/onchain/types";
import type { TransactionAction } from "../../src/types";
import { createOffchainOverlay } from "../../src/utils/offchain";

const TOKEN: Address = "0x1111111111111111111111111111111111111111";
const OWNER: Address = "0x2222222222222222222222222222222222222222";
const SPENDER: Address = "0x3333333333333333333333333333333333333333";

type Result = { status: "success"; result: boolean } | { status: "failure" };
const accepted: Result = { status: "success", result: true };
const returnedFalse: Result = { status: "success", result: false };
const refused: Result = { status: "failure" };

/** The amounts approved for 100 units over `allowance`, on a token that
 *  answers the probe with `probe`; `smart` builds them for a smart batch. */
async function approved(
  allowance: bigint,
  probe: () => Promise<Result[]>,
  smart = false,
  mode?: "exact",
) {
  let probes = 0;
  const client = {
    readContract: async () => allowance,
    multicall: () => {
      probes++;
      return probe();
    },
  } as unknown as PublicClient;
  const module = {
    getClient: async () => client,
    getChainId: async () => 1,
    context: { offchain: createOffchainOverlay() },
  } as unknown as Module;
  const build = () =>
    buildApprovalActions(module, TOKEN, OWNER, SPENDER, 100n, mode);
  const actions = smart
    ? await withSmartCompileContext(
        module,
        {
          core: CORE_ADDRESS,
          operators: OPERATIONS_ADDRESS,
          interpreters: {
            batchContext: {
              smartState: { plan: { salt: "0x01" }, snapshots: new Map() },
            },
          },
        } as unknown as CompileCtx,
        build,
      )
    : await build();
  const amounts = (actions as TransactionAction[]).map((action) => {
    const { args } = decodeFunctionData({ abi: erc20Abi, data: action.data! });
    return args![1] as bigint;
  });
  const conditional = (actions as TransactionAction[]).map((a) => !!a.onlyIf);
  return { amounts, probes, conditional };
}

describe("SDK > buildApprovalActions", () => {
  it("lowers a larger allowance only for an exact approval, respecting reset requirements", async () => {
    const probe = async () => [accepted, accepted];
    expect(await approved(500n, probe)).toMatchObject({
      amounts: [],
      probes: 0,
    });
    expect((await approved(500n, probe, false, "exact")).amounts).toEqual([
      100n,
    ]);
    expect(
      (await approved(500n, async () => [accepted, refused], false, "exact"))
        .amounts,
    ).toEqual([0n, 100n]);
  });

  it("replaces a leftover allowance with one approve when the token allows it", async () => {
    expect(
      (await approved(64n, async () => [accepted, accepted])).amounts,
    ).toEqual([100n]);
  });

  it("resets first when the token refuses to change a nonzero allowance", async () => {
    for (const second of [refused, returnedFalse])
      expect(
        (await approved(64n, async () => [accepted, second])).amounts,
      ).toEqual([0n, 100n]);
  });

  it("requires both probe calls to succeed before skipping the reset", async () => {
    for (const smart of [false, true]) {
      for (const results of [[], [accepted], [accepted, accepted, accepted]]) {
        const { amounts } = await approved(64n, async () => results, smart);
        expect(amounts).toEqual([0n, 100n]);
      }
    }
  });

  it("resets first when the token could not be asked", async () => {
    const { amounts } = await approved(64n, async () => {
      throw new Error("no multicall on this chain");
    });
    expect(amounts).toEqual([0n, 100n]);
  });

  it("asks nothing when there is no allowance to replace, or it suffices", async () => {
    const probe = async () => [accepted, accepted];
    expect(await approved(0n, probe)).toMatchObject({
      amounts: [100n],
      probes: 0,
    });
    expect(await approved(100n, probe)).toMatchObject({
      amounts: [],
      probes: 0,
    });
  });

  it("leaves the decision to the chain in a smart batch, except for an exact approval", async () => {
    const probe = async () => [accepted, refused];
    expect((await approved(0n, probe, true)).conditional).toEqual([true, true]);
    expect((await approved(0n, probe, true, "exact")).conditional).toEqual([
      false,
      false,
    ]);
  });

  it("has one approval in a smart batch, and a reset only for a token that needs it", async () => {
    // The allowance the batch will find is not known: 0 now says nothing.
    for (const allowance of [0n, 64n, 100n]) {
      expect(
        (await approved(allowance, async () => [accepted, accepted], true))
          .amounts,
      ).toEqual([100n]);
      expect(
        (await approved(allowance, async () => [accepted, refused], true))
          .amounts,
      ).toEqual([0n, 100n]);
    }
  });
});
