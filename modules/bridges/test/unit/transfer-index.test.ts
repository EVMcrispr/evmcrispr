import { describe, expect, it } from "bun:test";
import type { ReceiptLog } from "@evmcrispr/sdk";
import type { Address, Hex } from "viem";
import type Bridges from "../../src";
import { ADAPTERS } from "../../src/adapters/registry";
import { CCTP_MESSAGE_TRANSMITTER_V2 } from "../../src/addresses";
import { onlyTransfer, transferAt } from "../../src/utils/detect";
import { indexOf } from "../../src/utils/transfer";
import { MESSAGE_SENT_TOPIC } from "../fixtures/cctp-transfer";

const cctp = ADAPTERS.cctpv2;
const log = (address: Address, data: Hex): ReceiptLog => ({
  address,
  topics: [MESSAGE_SENT_TOPIC as Hex],
  data,
});
const first = log(CCTP_MESSAGE_TRANSMITTER_V2, "0x01");
const other = log("0x1111111111111111111111111111111111111111", "0x02");
const second = log(CCTP_MESSAGE_TRANSMITTER_V2, "0x03");
const src = { chainId: 1, logs: [first, other, second] };

/** The transfers the run itself sent in that transaction. */
const sentBy = (...numbers: number[]) =>
  ({ sentWith: () => numbers }) as never as Bridges;
const transfer = (number: number) => ({
  adapter: cctp,
  srcChainId: 1,
  dstChainId: 8453,
  number,
  sent: "0x12" as Hex,
});

describe("Bridges > which transfer of a transaction", () => {
  it("is counted among those of the adapter alone", () => {
    expect(transferAt(cctp, src, 1)).toBe(second);
    expect(() => transferAt(cctp, src, 2)).toThrow("holds 2 CCTPv2 transfers");
  });

  it("is read without the others, and with what is no transfer", () => {
    expect(onlyTransfer(cctp, src, 1).logs).toEqual([other, second]);
    expect(onlyTransfer(cctp, src, undefined)).toBe(src);
  });

  it("is its command's turn, in whatever order they were confirmed", () => {
    expect(indexOf(sentBy(8, 5), transfer(5), src)).toBe(0);
    expect(indexOf(sentBy(8, 5), transfer(8), src)).toBe(1);
  });

  it("is not guessed when another call of the transaction sent one", () => {
    expect(indexOf(sentBy(5), transfer(5), src)).toBeUndefined();
  });
});
