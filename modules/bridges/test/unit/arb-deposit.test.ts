import { describe, expect, it } from "bun:test";
import type { Hex, Log } from "viem";
import {
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  pad,
  parseAbi,
  toEventSelector,
  toHex,
} from "viem";
import { arbitrum } from "viem/chains";
import {
  ARB_RETRYABLE_TX,
  findArbDeposits,
} from "../../src/adapters/lib/arbDeposit";
import native from "../../src/adapters/native";
import { ARB_INBOX } from "../../src/addresses";
import { ambiguousTransfer } from "../../src/utils/follow";
import fixtures from "../fixtures/arb-deposits.json";

// Two real deposits from Ethereum (December 2026) and the Arbitrum
// transactions they became, read on Arbitrum: a token deposit's retryable
// ticket (type 0x69) and an ETH deposit (type 0x64).
const token = fixtures.tokenDeposit as unknown as {
  hash: Hex;
  logs: Log[];
  arbitrumTx: Hex;
};
const eth = fixtures.ethDeposit as unknown as typeof token;
const TICKET = token.arbitrumTx;

const REDEEM_SCHEDULED = toEventSelector(
  "RedeemScheduled(bytes32,bytes32,uint64,uint64,address,uint256,uint256)",
);
const RETRY = `0x${"7e".repeat(32)}` as Hex;
const NOW = 1_800_000_000n;

/** A RedeemScheduled log for the ticket, pointing at `RETRY`. */
const scheduled = {
  address: ARB_RETRYABLE_TX,
  topics: [REDEEM_SCHEDULED, TICKET, RETRY, pad("0x01")],
  data: encodeAbiParameters(
    [
      { type: "uint64" },
      { type: "address" },
      { type: "uint256" },
      { type: "uint256" },
    ],
    [0n, ARB_RETRYABLE_TX, 0n, 0n],
  ),
  blockNumber: "0x10",
  transactionHash: TICKET,
  logIndex: "0x0",
  blockHash: `0x${"bb".repeat(32)}`,
  transactionIndex: "0x0",
  removed: false,
};

const receipt = (hash: Hex, status: "0x1" | "0x0", logs: unknown[] = []) => ({
  transactionHash: hash,
  status,
  blockNumber: "0x10",
  blockHash: `0x${"bb".repeat(32)}`,
  transactionIndex: "0x0",
  from: ARB_RETRYABLE_TX,
  to: ARB_RETRYABLE_TX,
  cumulativeGasUsed: "0x0",
  gasUsed: "0x0",
  effectiveGasPrice: "0x0",
  logsBloom: `0x${"00".repeat(256)}`,
  type: "0x69",
  contractAddress: null,
  logs,
});

/** Arbitrum as the deposit's phases see it. */
function arbitrumWith(state: {
  creation?: "0x1" | "0x0";
  ethReceipt?: "0x1" | "0x0";
  otherTicket?: boolean;
  timeoutError?: Hex;
  removed?: boolean;
  wrongRetry?: boolean;
  autoRedeem?: "0x1" | "0x0";
  /** The ticket's timeout; undefined = no ticket (NoTicketWithID). */
  timeout?: bigint;
  /** A later redeem found by the log search. */
  laterRedeem?: "0x1" | "0x0";
}) {
  const retryableAbi = parseAbi([
    "function getTimeout(bytes32) view returns (uint256)",
  ]);
  return custom({
    async request({ method, params }: { method: string; params?: any[] }) {
      switch (method) {
        case "eth_chainId":
          return toHex(arbitrum.id);
        case "eth_getTransactionReceipt": {
          const [hash] = params as [Hex];
          if (hash === eth.arbitrumTx && state.ethReceipt)
            return receipt(hash, state.ethReceipt);
          if (hash === TICKET && state.creation)
            return receipt(
              state.otherTicket ? RETRY : TICKET,
              state.creation,
              state.autoRedeem
                ? [{ ...scheduled, removed: state.removed ?? false }]
                : [],
            );
          if (hash === RETRY && (state.autoRedeem ?? state.laterRedeem))
            return receipt(
              state.wrongRetry ? TICKET : RETRY,
              (state.autoRedeem ?? state.laterRedeem)!,
            );
          return null;
        }
        case "eth_call": {
          const { data } = params?.[0] ?? {};
          decodeFunctionData({ abi: retryableAbi, data });
          if (state.timeout === undefined) {
            // NoTicketWithID()
            throw Object.assign(new Error("execution reverted"), {
              code: 3,
              data: state.timeoutError ?? "0x80698456",
            });
          }
          return encodeAbiParameters([{ type: "uint256" }], [state.timeout]);
        }
        case "eth_blockNumber":
          return toHex(3_000_000n);
        case "eth_getBlockByNumber": {
          const tag = params?.[0];
          const number = tag === "latest" ? 3_000_000n : BigInt(tag);
          // One second per block from the creation at block 16.
          return {
            number: toHex(number),
            timestamp: toHex(
              tag === "latest" ? NOW : NOW - 3_000_000n + number,
            ),
            hash: `0x${"cc".repeat(32)}`,
            parentHash: `0x${"cc".repeat(32)}`,
            transactions: [],
            baseFeePerGas: "0x0",
            gasLimit: "0x0",
            gasUsed: "0x0",
            logsBloom: `0x${"00".repeat(256)}`,
            miner: ARB_RETRYABLE_TX,
            extraData: "0x",
            difficulty: "0x0",
            size: "0x0",
            uncles: [],
          };
        }
        case "eth_getLogs":
          return state.laterRedeem ? [scheduled] : [];
        default:
          throw new Error(`unexpected ${method}`);
      }
    },
  });
}

const moduleOn = (transport: ReturnType<typeof custom>) =>
  ({
    getChainId: async () => 1,
    getClient: () => {
      throw new Error("unused");
    },
    getTransport: () => transport,
  }) as any;

const tokenSrc = { chainId: 1, hash: token.hash, logs: token.logs };

describe("Bridges > Arbitrum deposits > ids", () => {
  it("computes a token deposit's ticket id as Arbitrum does", () => {
    expect(findArbDeposits(token.logs)).toEqual([
      { kind: "retryable", ticketId: token.arbitrumTx },
    ]);
  });

  it("computes an ETH deposit's Arbitrum transaction as Arbitrum does", () => {
    expect(findArbDeposits(eth.logs)).toEqual([
      { kind: "eth", l2TxHash: eth.arbitrumTx },
    ]);
  });

  it("ignores the same events from any contract but Arbitrum's", () => {
    const forged = token.logs.map((l) => ({
      ...l,
      address: "0x0000000000000000000000000000000000000bad",
    })) as Log[];
    expect(findArbDeposits(forged)).toEqual([]);
  });
});

describe("Bridges > Arbitrum deposits > status and claim", () => {
  const statusWith = (state: Parameters<typeof arbitrumWith>[0]) =>
    native.status(moduleOn(arbitrumWith(state)), tokenSrc as any);

  it("can identify all Arbitrum deposits and redeem only the open tickets", async () => {
    const src = { ...tokenSrc, logs: [...token.logs, ...eth.logs] };
    expect(ambiguousTransfer(native, src)).toBe(false);
    const module = moduleOn(
      arbitrumWith({ creation: "0x1", ethReceipt: "0x1", timeout: NOW + 100n }),
    );
    expect(await native.status(module, src)).toBe("claimable");
    expect(
      (await native.buildClaim?.(module, src, arbitrum.id))?.actions,
    ).toHaveLength(1);
    expect(
      await native.status(
        moduleOn(arbitrumWith({ creation: "0x1", autoRedeem: "0x1" })),
        src,
      ),
    ).toBe("pending");
    expect(
      await native.status(
        moduleOn(
          arbitrumWith({
            creation: "0x1",
            autoRedeem: "0x1",
            ethReceipt: "0x1",
          }),
        ),
        src,
      ),
    ).toBe("done");
  });

  it("cannot group repeated or incomplete inbox evidence", () => {
    const inbox = eth.logs.find(
      (log) => log.address.toLowerCase() === ARB_INBOX.toLowerCase(),
    )!;
    for (const extra of [token.logs, [inbox]]) {
      expect(
        ambiguousTransfer(native, {
          ...tokenSrc,
          logs: [...token.logs, ...extra],
        }),
      ).toBe(true);
    }
  });

  it("refuses an inbox body that contradicts the Bridge event", async () => {
    const logs = eth.logs.map((log) =>
      log.address.toLowerCase() === ARB_INBOX.toLowerCase()
        ? { ...log, data: `${log.data.slice(0, 130)}${"00".repeat(64)}` as Hex }
        : log,
    );
    expect(
      await native.status(moduleOn(arbitrumWith({})), { ...tokenSrc, logs }),
    ).toBe("unknown");
    expect(() => findArbDeposits(logs)).toThrow("message data");
  });

  it("requires a successful receipt on Arbitrum for an ETH deposit", async () => {
    for (const [ethReceipt, expected] of [
      ["0x0", "failed"],
      ["0x1", "done"],
    ] as const) {
      expect(
        await native.status(moduleOn(arbitrumWith({ ethReceipt })), {
          chainId: 1,
          hash: eth.hash,
          logs: eth.logs,
        }),
      ).toBe(expected);
    }
  });

  it.each([{ otherTicket: true }, { removed: true }, { wrongRetry: true }])(
    "does not report success for inconsistent ticket evidence %j",
    async (change) => {
      expect(
        await statusWith({ creation: "0x1", autoRedeem: "0x1", ...change }),
      ).toBe("unknown");
    },
  );

  it("keeps a failed timeout lookup distinct from an absent ticket", async () => {
    expect(
      await statusWith({ creation: "0x1", timeoutError: "0xdeadbeef" }),
    ).toBe("unknown");
  });

  it("is pending until Arbitrum creates the ticket", async () => {
    expect(await statusWith({})).toBe("pending");
  });

  it("is failed when the ticket could not be created", async () => {
    expect(await statusWith({ creation: "0x0" })).toBe("failed");
  });

  it("is done once the automatic redeem succeeded", async () => {
    expect(await statusWith({ creation: "0x1", autoRedeem: "0x1" })).toBe(
      "done",
    );
  });

  it("is claimable while a ticket whose redeem failed is still open", async () => {
    expect(
      await statusWith({
        creation: "0x1",
        autoRedeem: "0x0",
        timeout: NOW + 86_400n,
      }),
    ).toBe("claimable");
  });

  it("is done when someone redeemed the ticket later", async () => {
    expect(
      await statusWith({
        creation: "0x1",
        autoRedeem: undefined,
        laterRedeem: "0x1",
      }),
    ).toBe("done");
  });

  it("is failed once the ticket expired unredeemed", async () => {
    expect(await statusWith({ creation: "0x1" })).toBe("failed");
  });

  it("redeems an open ticket on Arbitrum", async () => {
    const plan = await native.buildClaim?.(
      moduleOn(
        arbitrumWith({
          creation: "0x1",
          autoRedeem: "0x0",
          timeout: NOW + 86_400n,
        }),
      ),
      tokenSrc as any,
      arbitrum.id,
    );
    expect(plan?.actions).toHaveLength(1);
    const [action] = plan!.actions as { to: string; data: Hex }[];
    expect(action.to).toBe(ARB_RETRYABLE_TX);
    expect(
      decodeFunctionData({
        abi: parseAbi(["function redeem(bytes32) returns (bytes32)"]),
        data: action.data,
      }).args,
    ).toEqual([TICKET]);
  });

  it("says why there is nothing to redeem", async () => {
    let error: Error | undefined;
    try {
      await native.buildClaim?.(
        moduleOn(arbitrumWith({ creation: "0x1", autoRedeem: "0x1" })),
        tokenSrc as any,
        arbitrum.id,
      );
    } catch (err) {
      error = err as Error;
    }
    expect(error?.message).toContain("it already arrived on Arbitrum");
  });
});
