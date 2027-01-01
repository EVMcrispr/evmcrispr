import "../setup";
import { describe, expect, it } from "bun:test";
import { runBoxes } from "@evmcrispr/test-utils/evml";
import { maxUint256 } from "viem";
import { GNO, OTHER_ADDRESS, SOME_ADDRESS } from "../fixtures";

/** The title of the box of each command written in EVML: its comment, with
 *  the amount said in the token. */
describe("Token > boxes", () => {
  for (const [line, title] of [
    [
      `approve 100e6 ${GNO} for ${SOME_ADDRESS}`,
      `Approve 100 TKN for ${SOME_ADDRESS}`,
    ],
    [
      `approve ${maxUint256} ${GNO} for ${SOME_ADDRESS}`,
      `Approve unlimited TKN for ${SOME_ADDRESS}`,
    ],
    [`burn 2.5e6 ${GNO}`, "Burn 2.5 TKN"],
    [
      `burn-from 100e6 ${GNO} from ${SOME_ADDRESS}`,
      `Burn 100 TKN of ${SOME_ADDRESS}`,
    ],
    [`mint 100e6 ${GNO} to ${SOME_ADDRESS}`, `Mint 100 TKN to ${SOME_ADDRESS}`],
    [
      `transfer 100e6 ${GNO} to ${SOME_ADDRESS}`,
      `Transfer 100 TKN to ${SOME_ADDRESS}`,
    ],
    [
      `transfer-from 100e6 ${GNO} from ${SOME_ADDRESS} to ${OTHER_ADDRESS}`,
      `Transfer 100 TKN from ${SOME_ADDRESS} to ${OTHER_ADDRESS}`,
    ],
    [
      `set-approval-for-all ${GNO} ${SOME_ADDRESS} false`,
      `Revoke ${SOME_ADDRESS} for all of TKN`,
    ],
  ])
    it(`${line.split(" ")[0]}: ${title.split(" ").slice(0, 3).join(" ")}`, async () => {
      const { last } = await runBoxes(`load token\ntoken:${line}`, {
        reads: {
          "decimals() view returns (uint8)": 6,
          "symbol() view returns (string)": "TKN",
        },
      });
      expect(last.title).toBe(title);
      if (line.startsWith("set-approval"))
        expect(last.fields).toEqual([
          ["token", GNO],
          ["approved", "false"],
        ]);
    });
});
