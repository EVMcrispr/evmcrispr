import "../setup";
import { describe, expect, it } from "bun:test";
import { TEST_ACCOUNT_ADDRESS } from "@evmcrispr/test-utils";
import { runBoxes } from "@evmcrispr/test-utils/evml";
import { encodeAbiParameters, toEventSelector, toHex } from "viem";
import { GIVPOWER_LM } from "../fixtures";

describe("Giveth > boxes", () => {
  it("ends a lock with the date it can be unlocked from", async () => {
    const day = 86_400;
    const { last } = await runBoxes("load giveth\ngiveth:lock 5000e18 3", {
      logs: [
        {
          address: GIVPOWER_LM,
          topics: [
            toEventSelector("TokenLocked(address,uint256,uint256,uint256)"),
            toHex(BigInt(TEST_ACCOUNT_ADDRESS), { size: 32 }),
          ],
          data: encodeAbiParameters(
            [{ type: "uint256" }, { type: "uint256" }, { type: "uint256" }],
            [5000n * 10n ** 18n, 3n, 132n],
          ),
        },
      ],
      reads: {
        "currentRound() view returns (uint256)": 129n,
        "roundEndsIn() view returns (uint256)": BigInt(2 * day),
      },
    });
    expect(last.title).toBe("Lock 5,000 GIV for 3 rounds");
    expect(last.state).toBe("done");
    expect(last.detail).toStartWith("Locked. It can be unlocked from ");
    const said = Date.parse(last.detail!.split("from ")[1]) / 1000;
    expect(Math.abs(said - Date.now() / 1000 - 44 * day)).toBeLessThan(90);
  });

  it("says when a smart block found nothing to lock", async () => {
    const { last, details } = await runBoxes(
      "load giveth\nbatch !(\n  giveth:lock max 3\n)",
      {
        logs: [],
        reads: {
          "currentRound() view returns (uint256)": 129n,
          "roundEndsIn() view returns (uint256)": 86_400n,
        },
      },
    );
    expect(JSON.stringify([last, details])).toContain(
      "There was nothing to lock",
    );
  });
});
