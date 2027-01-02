import { describe, expect, it } from "bun:test";
import type { Address, Log } from "viem";
import { arbitrum, base, mainnet, optimism } from "viem/chains";
import { ADAPTERS } from "../../src/adapters/registry";
import { CCTP_MESSAGE_TRANSMITTER_V2 } from "../../src/addresses";
import { detectAdapter } from "../../src/utils/detect";
import { ambiguousTransfer } from "../../src/utils/follow";
import { MESSAGE_SENT_TOPIC } from "../fixtures/cctp-transfer";

/** `MessagePassed` and `L2ToL1Tx`, as real withdrawals log them. */
const MESSAGE_PASSED =
  "0x02a52367d10742d8032712c1bb8e0144ff1ec5ffda1ed7d70bb05a2744955054";
const L2_TO_L1_TX =
  "0x3e7aafa77dbf186b7fd488006beff893744caa3c4f6f299e8a709fa2087374fc";
const MESSAGE_PASSER = "0x4200000000000000000000000000000000000016";
const ARB_SYS = "0x0000000000000000000000000000000000000064";

const src = (chainId: number, ...events: [string, Address][]) => ({
  chainId,
  hash: `0x${"12".repeat(32)}` as const,
  logs: events.map(
    ([topic, address]) => ({ topics: [topic], address }) as unknown as Log,
  ),
});
const detected = (...args: Parameters<typeof src>) =>
  detectAdapter(src(...args))?.name;

describe("Bridges > the bridge a transaction used", () => {
  it("is the canonical one for a withdrawal, on each chain that has them", () => {
    for (const chain of [base, optimism])
      expect(detected(chain.id, [MESSAGE_PASSED, MESSAGE_PASSER])).toBe(
        "NativeBridge",
      );
    expect(detected(arbitrum.id, [L2_TO_L1_TX, ARB_SYS])).toBe("NativeBridge");
  });

  it("is told by the contract too, and by the chain", () => {
    expect(detected(base.id, [MESSAGE_PASSED, ARB_SYS])).toBeUndefined();
    expect(detected(arbitrum.id, [L2_TO_L1_TX, MESSAGE_PASSER])).toBe(
      undefined,
    );
    expect(detected(mainnet.id, [MESSAGE_PASSED, MESSAGE_PASSER])).toBe(
      undefined,
    );
  });

  it("is still found for the transfers a simulation delivers", () => {
    expect(
      detected(base.id, [MESSAGE_SENT_TOPIC, CCTP_MESSAGE_TRANSMITTER_V2]),
    ).toBe("CCTPv2");
  });

  it("asks for the adapter when one transaction uses two bridges", () => {
    expect(() =>
      detected(
        base.id,
        [MESSAGE_PASSED, MESSAGE_PASSER],
        [MESSAGE_SENT_TOPIC, CCTP_MESSAGE_TRANSMITTER_V2],
      ),
    ).toThrow("several bridges");
  });

  it("ignores another contract emitting the same event", () => {
    expect(
      ambiguousTransfer(
        ADAPTERS.nativebridge,
        src(
          base.id,
          [MESSAGE_PASSED, MESSAGE_PASSER],
          [MESSAGE_PASSED, ARB_SYS],
        ),
      ),
    ).toBe(false);
  });

  it("is not followed when a transaction starts two withdrawals", () => {
    const native = ADAPTERS.nativebridge;
    const one: [string, Address] = [MESSAGE_PASSED, MESSAGE_PASSER];
    expect(ambiguousTransfer(native, src(base.id, one))).toBe(false);
    expect(ambiguousTransfer(native, src(base.id, one, one))).toBe(true);
  });
});
