import "../../setup";
import { describe, expect, it } from "bun:test";
import { type Module, NATIVE_LOG_ADDRESS } from "@evmcrispr/sdk";
import {
  type Address,
  encodeAbiParameters,
  encodeEventTopics,
  type Hex,
  type Log,
  parseAbi,
} from "viem";
import { renderTxSummary } from "../../../src/utils/renderTxSummary";
import type { TxContext } from "../../../src/utils/txContext";

const ALICE = "0x00000000000000000000000000000000000A11cE";
const BOB = "0x0000000000000000000000000000000000000B0b";
const TOKEN = "0x00000000000000000000000000000000000070c0";
const ABI = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Burn(address indexed account, uint256 value)",
]);
const amount = (value: bigint) =>
  encodeAbiParameters([{ type: "uint256" }], [value]);

const transfer = (address: Address, value: bigint) =>
  ({
    address,
    topics: encodeEventTopics({
      abi: ABI,
      eventName: "Transfer",
      args: { from: ALICE, to: BOB },
    }),
    data: amount(value),
  }) as unknown as Log;

/** The log lines of the summary of a Gnosis transaction with `logs`. */
async function logLines(logs: Log[]): Promise<string[]> {
  const unreachable = async () => {
    throw new Error("offline");
  };
  const summary = await renderTxSummary(
    {
      getTransport: () => () => {
        throw new Error("offline");
      },
    } as unknown as Module,
    {
      chainId: 100,
      hash: `0x${"11".repeat(32)}`,
      tx: { from: ALICE, to: BOB, value: 0n, input: "0x" },
      receipt: {
        status: "success",
        blockNumber: 1n,
        gasUsed: 21_000n,
        effectiveGasPrice: 1n,
        logs,
      },
      client: { getCode: async () => undefined, getChainId: async () => 100 },
      getBlock: unreachable,
    } as unknown as TxContext,
  );
  const lines = summary.split("\n");
  return lines.slice(lines.findIndex((l) => l.startsWith("Logs (")) + 1);
}

describe("Receipts > tx summary > native currency logs (EIP-7708)", () => {
  it("says a native transfer in the chain's currency, however small", async () => {
    expect(
      await logLines([
        transfer(NATIVE_LOG_ADDRESS, 5n * 10n ** 17n),
        transfer(NATIVE_LOG_ADDRESS, 1n),
      ]),
    ).toEqual([
      `  XDAI transfer: 0.5 XDAI from ${ALICE} to ${BOB}`,
      `  XDAI transfer: 0.000000000000000001 XDAI from ${ALICE} to ${BOB}`,
    ]);
  });

  it("says a balance a selfdestruct burned", async () => {
    const burn = {
      address: NATIVE_LOG_ADDRESS,
      topics: encodeEventTopics({
        abi: ABI,
        eventName: "Burn",
        args: { account: ALICE },
      }),
      data: amount(10n ** 18n),
    } as unknown as Log;
    expect(await logLines([burn])).toEqual([
      `  XDAI burned: 1 XDAI from ${ALICE}`,
    ]);
  });

  it("does not take a token's Transfer, or an unknown log, for one", async () => {
    const unknown = {
      address: NATIVE_LOG_ADDRESS,
      topics: [`0x${"22".repeat(32)}` as Hex],
      data: "0x",
    } as unknown as Log;
    const lines = await logLines([transfer(TOKEN, 1n), unknown]);
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line).toEndWith("(undecoded)");
  });
});
