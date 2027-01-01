import { beforeEach, describe, it } from "bun:test";
import { readPhrase } from "@evmcrispr/sdk/host";
import { expect } from "@evmcrispr/test-utils";
import { HttpResponse, http } from "@evmcrispr/test-utils/msw/server";
import type { Hex, Log } from "viem";
import { encodeAbiParameters, encodeEventTopics, pad, parseAbi } from "viem";
import { base } from "viem/chains";
import across from "../../../src/adapters/across";
import ccip, { CCIP_MESSAGE_SENT_TOPIC } from "../../../src/adapters/ccip";
import layerzero from "../../../src/adapters/layerzero";
import type { TransferStage } from "../../../src/adapters/types";
import { ACROSS_SPOKE_POOL, CCIP_SELECTORS } from "../../../src/addresses";
import { acrossState, ccipState, lzState } from "../../fixtures/msw-handlers";
import { server } from "../../setup";

// What each bridge's own app shows, as the adapters' statuses: the APIs are
// mocked, the mapping is what is tested.

const HASH = `0x${"12".repeat(32)}` as Hex;
const module = {} as any;

/** A stage as it is shown: its words read. */
const shown = async (stage: Promise<TransferStage>) => {
  const read = await stage;
  return { ...read, detail: await readPhrase(read.detail, module) };
};
const DEPOSIT_ID = 77n;

const depositEvent = parseAbi([
  "event FundsDeposited(bytes32 inputToken, bytes32 outputToken, uint256 inputAmount, uint256 outputAmount, uint256 indexed destinationChainId, uint256 indexed depositId, uint32 quoteTimestamp, uint32 fillDeadline, uint32 exclusivityDeadline, bytes32 indexed depositor, bytes32 recipient, bytes32 exclusiveRelayer, bytes message)",
]);

/** An Across deposit on Base, whose fill deadline is `fillDeadline`. */
function acrossDeposit(fillDeadline: number) {
  const word = pad("0x01");
  const log = {
    address: ACROSS_SPOKE_POOL[base.id],
    topics: encodeEventTopics({
      abi: depositEvent,
      eventName: "FundsDeposited",
      args: { destinationChainId: 1n, depositId: DEPOSIT_ID, depositor: word },
    }),
    data: encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "uint256" },
        { type: "uint256" },
        { type: "uint32" },
        { type: "uint32" },
        { type: "uint32" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "bytes" },
      ],
      [word, word, 1n, 1n, 0, fillDeadline, 0, word, word, "0x"],
    ),
  } as unknown as Log;
  return { chainId: base.id, hash: HASH, logs: [log] };
}

const sent = {
  dstChainId: 1,
  amount: "250 USDT0",
  format: (amount: bigint) => `${amount} WETH`,
};

const inAnHour = Math.floor(Date.now() / 1000) + 3600;
const anHourAgo = Math.floor(Date.now() / 1000) - 3600;

describe("Bridges > adapter statuses > Across", () => {
  beforeEach(() => acrossState.reset());

  for (const code of [404, 503, 200]) {
    it(`does not infer a refund from an unconfirmed deposit (HTTP ${code})`, async () => {
      server.use(
        http.get("https://app.across.to/api/deposit/status", () =>
          HttpResponse.json({}, { status: code }),
        ),
      );
      try {
        const src = acrossDeposit(anHourAgo);
        expect(await across.status(module, src)).to.eq("unknown");
        if (code === 503)
          await expectRejects(across.stage(module, src, sent), "HTTP 503");
        else
          expect((await across.stage(module, src, sent)).end).to.equal(
            undefined,
          );
      } finally {
        server.resetHandlers();
      }
    });
  }

  it("is done once filled", async () => {
    acrossState.statuses[String(DEPOSIT_ID)] = "filled";
    expect(await across.status(module, acrossDeposit(inAnHour))).to.eq("done");
  });

  it("is pending while relayers still have time to fill it", async () => {
    expect(await across.status(module, acrossDeposit(inAnHour))).to.eq(
      "pending",
    );
  });

  it("is refunded once its fill deadline passed unfilled", async () => {
    expect(await across.status(module, acrossDeposit(anHourAgo))).to.eq(
      "refunded",
    );
  });

  it("is refunded once Across sent the refund", async () => {
    acrossState.refunds[String(DEPOSIT_ID)] = HASH;
    expect(await across.status(module, acrossDeposit(inAnHour))).to.eq(
      "refunded",
    );
  });
});

describe("Bridges > adapter statuses > LayerZero", () => {
  beforeEach(() => lzState.reset());
  const src = { chainId: base.id, hash: HASH, logs: [] };

  for (const [scan, status] of [
    ["INFLIGHT", "pending"],
    ["CONFIRMING", "pending"],
    ["DELIVERED", "done"],
    ["FAILED", "failed"],
    ["PAYLOAD_STORED", "failed"],
    ["BLOCKED", "failed"],
  ] as const) {
    it(`reads Scan's ${scan} as ${status}`, async () => {
      lzState.status = scan;
      expect(await layerzero.status(module, src)).to.eq(status);
    });
  }

  it("does not present the first of several LayerZero messages as the whole transfer", async () => {
    server.use(
      http.get("https://scan.layerzero-api.com/v1/messages/tx/:hash", () =>
        HttpResponse.json({
          data: [
            { status: { name: "DELIVERED" } },
            { status: { name: "FAILED" } },
          ],
        }),
      ),
    );
    try {
      expect(await layerzero.status(module, src)).to.equal("unknown");
      await expectRejects(
        layerzero.stage(module, src, sent),
        "several LayerZero messages",
      );
    } finally {
      server.resetHandlers();
    }
  });

  it("is unknown when Scan has not indexed the transaction", async () => {
    expect(await layerzero.status(module, src)).to.eq("unknown");
  });

  it("points a failed message to its retry on LayerZero Scan", async () => {
    lzState.status = "PAYLOAD_STORED";
    let error: Error | undefined;
    try {
      await layerzero.buildClaim?.(module, src, 1);
    } catch (err) {
      error = err as Error;
    }
    expect(error?.message).to.include(
      `anyone can retry it from https://layerzeroscan.com/tx/${HASH}`,
    );
  });
});

describe("Bridges > adapter statuses > CCIP", () => {
  beforeEach(() => ccipState.reset());
  const MESSAGE_ID = `0x${"34".repeat(32)}` as Hex;
  // OnRamp 2.0: CCIPMessageSent(destChainSelector, sender, messageId, …).
  const src = {
    chainId: base.id,
    hash: HASH,
    logs: [
      {
        address: "0xF75bf16b03aaE98677926F0987F195A2153996B9",
        topics: [
          CCIP_MESSAGE_SENT_TOPIC,
          pad(`0x${CCIP_SELECTORS[1].toString(16)}`),
          pad("0x01"),
          MESSAGE_ID,
        ],
        data: "0x",
      },
    ] as unknown as Log[],
  };

  for (const [api, ready, status] of [
    ["SENT", false, "pending"],
    ["COMMITTED", false, "pending"],
    ["SUCCESS", false, "done"],
    ["FAILED", true, "failed"],
    ["VERIFIED", true, "failed"],
  ] as const) {
    it(`reads ${api}${ready ? " ready for manual execution" : ""} as ${status}`, async () => {
      ccipState.message = { status: api, readyForManualExecution: ready };
      expect(await ccip.status(module, src)).to.eq(status);
    });
  }

  it("matches the CCIP message id before claiming success", async () => {
    server.use(
      http.get("https://api.ccip.chain.link/v2/messages", () =>
        HttpResponse.json({
          data: [
            { messageId: HASH, status: "SUCCESS" },
            { messageId: MESSAGE_ID, status: "FAILED" },
          ],
        }),
      ),
    );
    try {
      expect(await ccip.status(module, src)).to.eq("failed");
      expect((await ccip.stage(module, src, sent)).end).to.eq("failed");
    } finally {
      server.resetHandlers();
    }
  });

  it("is unknown when the API does not know the transaction", async () => {
    expect(await ccip.status(module, src)).to.eq("unknown");
  });

  for (const message of [
    { status: "FAILED", readyForManualExecution: false },
    { status: "VERIFIED", readyForManualExecution: true },
  ]) {
    it(`points ${message.status} to manual execution in the explorer`, async () => {
      ccipState.message = message;
      await expectRejects(
        ccip.buildClaim!(module, src, 1),
        `execute it manually from https://ccip.chain.link/msg/${MESSAGE_ID}`,
      );
    });
  }
});

describe("Bridges > what a transfer's box says", () => {
  beforeEach(() => {
    acrossState.reset();
    ccipState.reset();
    lzState.reset();
  });
  const lzSrc = { chainId: base.id, hash: HASH, logs: [] };

  it("Across: waits with the fill deadline, then filled or refunded", async () => {
    const src = acrossDeposit(inAnHour);
    expect(await shown(across.stage(module, src, sent))).to.containSubset({
      detail: "Waiting for a relayer",
      eta: { until: inAnHour },
    });
    acrossState.statuses[String(DEPOSIT_ID)] = "filled";
    expect(await shown(across.stage(module, src, sent))).to.containSubset({
      over: 1,
      end: "done",
      detail: "Filled. 1 WETH received",
    });
    acrossState.reset();
    acrossState.refunds[String(DEPOSIT_ID)] = HASH;
    expect(await shown(across.stage(module, src, sent))).to.containSubset({
      end: "stopped",
      skipped: true,
      detail: "Not filled in time. Refunded on Base",
      links: { Refund: `https://basescan.org/tx/${HASH}` },
    });
  });

  it("LayerZero: on its way, received, or who can fix it", async () => {
    const stage = () => layerzero.stage(module, lzSrc, sent);
    expect(await shown(stage())).to.containSubset({
      over: 0,
      detail: "On its way",
    });
    lzState.status = "DELIVERED";
    expect(await shown(stage())).to.containSubset({
      end: "done",
      detail: "Received 250 USDT0",
    });
    lzState.status = "PAYLOAD_STORED";
    expect(await shown(stage())).to.containSubset({
      end: "failed",
      detail: "Arrived but did not run. Anyone can retry it",
    });
  });

  it("refuses to speak for a transaction without its transfer", async () => {
    await expectRejects(ccip.stage(module, lzSrc, sent), "no CCIP message");
    await expectRejects(across.stage(module, lzSrc, sent), "no Across deposit");
  });
});

async function expectRejects(promise: Promise<unknown>, message: string) {
  const error = await promise.then(
    () => undefined,
    (err: Error) => err,
  );
  expect(error?.message).to.include(message);
}
