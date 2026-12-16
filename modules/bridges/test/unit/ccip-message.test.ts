import { describe, expect, it } from "bun:test";
import type { Hex } from "viem";
import { decodeCcipTransfer } from "../../src/adapters/ccip";
import {
  decodeCcipMessageSent,
  decodeCcipMessageV1,
} from "../../src/adapters/lib/ccipMessage";
import realLog from "../fixtures/ccip-message-sent-v2.json";

// A real CCIPMessageSent from Base's OnRamp 2.0.0 (December 2026): 608
// tokens to the same address on Robinhood Chain, as Chainlink's API also
// reports it.
const log = realLog as { topics: Hex[]; data: Hex };

describe("Bridges > CCIP 2.0 messages", () => {
  it("decodes the MessageV1 a 2.0 OnRamp emits", () => {
    const { messageId, message } = decodeCcipMessageSent(log);
    expect(messageId).toBe(
      "0x5983d86c5b0870cc5949fa082dc6878c2a41f12a48c75eb96af527399b37c375",
    );
    expect(message.sourceChainSelector).toBe(15971525489660198786n);
    expect(message.destChainSelector).toBe(6180753054346818345n);
    expect(message.messageNumber).toBe(10980n);
    expect(message.tokenTransfer).toEqual({
      amount: 608_000000000000000000n,
      destToken: "0x4D3f37a965b21aB4122e92Dd41D2693E742c883b",
      tokenReceiver: "0x0847db17ca254E048B3c329177534D18893E9137",
    });
  });

  it("gives the simulated delivery the destination token itself", () => {
    expect(decodeCcipTransfer(log)).toEqual({
      token: "0x4D3f37a965b21aB4122e92Dd41D2693E742c883b",
      recipient: "0x0847db17ca254E048B3c329177534D18893E9137",
      amount: 608_000000000000000000n,
      onDestination: true,
    });
  });

  it("refuses a message cut short instead of reading past it", () => {
    const { message } = decodeCcipMessageSent(log);
    expect(message.data).toBe("0x");
    expect(() => decodeCcipMessageV1("0x01" as Hex)).toThrow(
      "CCIP message ends",
    );
  });
});
