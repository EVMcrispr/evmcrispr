import "../setup";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { stageTiming } from "@evmcrispr/sdk";
import { progressOf, type Reads, runBoxes } from "@evmcrispr/test-utils/evml";
import { toEventSelector, toHex } from "viem";
import { WXDAI } from "../fixtures";

const VAULT = "0x2222222222222222222222222222222222222222";
const id = (n: bigint) => toHex(n, { size: 32 });

describe("Vault > boxes", () => {
  const timing = { ...stageTiming };
  beforeAll(() => {
    stageTiming.every = 5;
  });
  afterAll(() => {
    Object.assign(stageTiming, timing);
  });

  const reads = (own: Reads): Reads => ({
    "supportsInterface(bytes4) view returns (bool)": true,
    "asset() view returns (address)": WXDAI,
    "share() view returns (address)": WXDAI,
    "allowance(address,address) view returns (uint256)": 0n,
    "symbol() view returns (string)": "WXDAI",
    "decimals() view returns (uint8)": 18,
    ...own,
  });

  it("follows a deposit request until its shares can be claimed", async () => {
    const ids = new Set<unknown>();
    let left = 3;
    const { last, details } = await runBoxes(
      `load vault\nvault:request-deposit 500e18 into ${VAULT}`,
      {
        logs: [
          {
            address: VAULT,
            topics: [
              toEventSelector(
                "DepositRequest(address,address,uint256,address,uint256)",
              ),
              id(1n),
              id(1n),
              id(9n),
            ],
          },
        ],
        reads: reads({
          "pendingDepositRequest(uint256,address) view returns (uint256)": ([
            request,
          ]: unknown[]) => {
            ids.add(request);
            return left-- > 0 ? 1n : 0n;
          },
          "claimableDepositRequest(uint256,address) view returns (uint256)":
            500n * 10n ** 18n,
          "maxMint(address) view returns (uint256)": 94312n * 10n ** 17n,
        }),
      },
    );
    expect(ids).toEqual(new Set([9n]));
    expect(last.title).toBe("Request a deposit of 500 WXDAI into the vault");
    expect(details).toContain("Requested. Waiting for the vault to process it");
    // The approval, the request and the wait.
    expect(last).toMatchObject({
      state: "done",
      detail: "Claimable: 9,431.2 shares. Run `vault:claim-deposit` next",
    });
    expect(progressOf(last)).toEqual([3, 3]);
  });

  it("says when a redemption is no longer pending", async () => {
    let left = 2;
    const { last } = await runBoxes(
      `load vault\nvault:request-redeem 5e18 of ${VAULT}`,
      {
        reads: reads({
          "pendingRedeemRequest(uint256,address) view returns (uint256)": () =>
            left-- > 0 ? 1n : 0n,
          "claimableRedeemRequest(uint256,address) view returns (uint256)": 0n,
        }),
      },
    );
    expect(last.title).toBe("Request a redemption of 5 WXDAI from the vault");
    expect(last).toMatchObject({
      state: "stopped",
      detail: "No longer pending: claimed or cancelled",
    });
  });

  it("says in the box of a smart batch that an approval may not be needed", async () => {
    const { last } = await runBoxes(
      `load vault\nbatch !(\n  vault:deposit 80e18 into ${VAULT} --to @me\n)`,
      {
        reads: reads({
          "supportsInterface(bytes4) view returns (bool)": false,
        }),
      },
    );
    expect(JSON.stringify(last)).toContain(
      "pprove 80 WXDAI if the allowance is too low",
    );
  });
});
