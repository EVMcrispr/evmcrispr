import type { Action } from "@evmcrispr/sdk";
import {
  addToken,
  chainLabel,
  clientFor,
  defineRelay,
  ErrorException,
  encodeAction,
  fetchJson,
  isChainFailure,
  phrase,
  rethrowUnanswered,
  WebRequestError,
} from "@evmcrispr/sdk";
import {
  smartAbiParameters,
  smartRead,
  snapshotSmartAmount,
} from "@evmcrispr/sdk/onchain";
import type { Address, Hex } from "viem";
import {
  decodeEventLog,
  encodeAbiParameters,
  encodeFunctionData,
  isAddressEqual,
  parseAbi,
  toEventSelector,
  zeroAddress,
} from "viem";
import {
  CCIP_API,
  CCIP_ROUTER,
  CCIP_SELECTOR_TO_CHAIN,
  CCIP_SELECTORS,
} from "../addresses";
import { received } from "../utils/phrases";
import { type SourceTx, statusReading } from "../utils/receipts";
import { decodeCcipMessageSent } from "./lib/ccipMessage";
import type {
  BridgeAdapter,
  BridgeFeeQuote,
  BridgeRequest,
  BridgeTransferStatus,
} from "./types";

const routerAbi = parseAbi([
  "struct EVMTokenAmount { address token; uint256 amount; }",
  "struct EVM2AnyMessage { bytes receiver; bytes data; EVMTokenAmount[] tokenAmounts; address feeToken; bytes extraArgs; }",
  "function getFee(uint64 destinationChainSelector, EVM2AnyMessage message) view returns (uint256 fee)",
  "function ccipSend(uint64 destinationChainSelector, EVM2AnyMessage message) payable returns (bytes32)",
  "function isChainSupported(uint64 chainSelector) view returns (bool)",
  "function getOnRamp(uint64 destChainSelector) view returns (address)",
]);

/** Client.EVMExtraArgsV1 tag + abi.encode(gasLimit). */
const EVM_EXTRA_ARGS_V1_TAG = "0x97a657c9";

/** Emitted by the OnRamp; the messageId is the first indexed topic on 1.6. */
export const CCIP_SEND_REQUESTED_TOPIC = toEventSelector(
  "CCIPSendRequested((uint64,address,address,uint64,uint256,bool,uint64,address,uint256,bytes,(address,uint256)[],bytes[],bytes32))",
);
/** OnRamp 2.0 (every lane here, December 2026): the destination selector,
 *  the sender and the message id are its indexed topics. */
export const CCIP_MESSAGE_SENT_TOPIC = toEventSelector(
  "CCIPMessageSent(uint64,address,bytes32,address,uint256,bytes,(address,uint32,uint32,uint256,bytes)[],bytes[])",
);

/** A message as Chainlink's CCIP API gives it, looked up by the
 *  transaction that sent it. */
interface CcipMessage {
  status?: string;
  readyForManualExecution?: boolean;
  messageId?: Hex;
}

async function fetchCcipMessage(
  src: SourceTx,
  signal?: AbortSignal,
): Promise<CcipMessage | undefined> {
  const body = await fetchJson<{ data?: CcipMessage[] }>(
    `${CCIP_API}/messages?sourceTransactionHash=${src.hash}`,
    {
      service: "Chainlink",
      signal,
    },
  ).catch((err) => {
    if (err instanceof WebRequestError && err.status === 404) return undefined;
    throw err;
  });
  const messages = body?.data ?? [];
  const id = findMessageId(src)?.toLowerCase();
  if (id && messages.some((m) => m.messageId !== undefined)) {
    const matches = messages.filter((m) => m.messageId?.toLowerCase() === id);
    if (matches.length === 1) return matches[0];
    throw new ErrorException(
      "Chainlink did not identify a unique matching CCIP message",
    );
  }
  if (messages.length > 1)
    throw new ErrorException(
      "The transaction has several CCIP messages. Check each on the CCIP Explorer.",
    );
  return messages[0];
}

function encodeExtraArgs(gasLimit: bigint): Hex {
  return `${EVM_EXTRA_ARGS_V1_TAG}${encodeAbiParameters(
    [{ type: "uint256" }],
    [gasLimit],
  ).slice(2)}` as Hex;
}

function buildMessage(req: BridgeRequest) {
  return {
    receiver: encodeAbiParameters([{ type: "address" }], [req.recipient]),
    data: "0x" as Hex,
    tokenAmounts: [{ token: req.token, amount: req.amount }],
    feeToken: zeroAddress, // pay the messaging fee in the native token
    // Token-only transfers to an EOA need no destination gas.
    extraArgs: encodeExtraArgs(0n),
  };
}

const ccip: BridgeAdapter = {
  name: "CCIP",
  kind: "onchain",

  supports(srcChainId, dstChainId, token) {
    if (srcChainId === dstChainId) return false;
    if (!(srcChainId in CCIP_ROUTER) || !(dstChainId in CCIP_SELECTORS))
      return false;
    // CCIP moves ERC-20s through token pools; the native token isn't one.
    if (token === zeroAddress) return false;
    return true;
  },

  requiresClaim() {
    return false;
  },

  async quote(module, req): Promise<BridgeFeeQuote> {
    const router = CCIP_ROUTER[req.srcChainId];
    const selector = CCIP_SELECTORS[req.dstChainId];
    const message = buildMessage(req);
    const client = await module.getClient();

    let fee: bigint;
    try {
      fee = (await client.readContract({
        address: router,
        abi: routerAbi,
        functionName: "getFee",
        args: [selector, message],
      })) as bigint;
    } catch (err) {
      throw new ErrorException(
        `CCIP can't route ${req.token} from ${chainLabel(req.srcChainId)} to ${chainLabel(req.dstChainId)} (the token may have no CCIP pool on this lane): ${(err as Error).message}`,
      );
    }

    return {
      tokenFee: 0n,
      nativeFee: fee,
      amountOut: req.amount,
      route: { router, selector, message, fee },
    };
  },

  async buildSmartBridge(module, req) {
    const router = CCIP_ROUTER[req.srcChainId];
    const selector = CCIP_SELECTORS[req.dstChainId];
    const message = {
      receiver: smartAbiParameters(
        module,
        [{ type: "address" }],
        [req.recipient],
      ),
      data: "0x",
      tokenAmounts: [{ token: req.token, amount: req.amount }],
      feeToken: zeroAddress,
      extraArgs: encodeExtraArgs(0n),
    };
    const fee = await snapshotSmartAmount(
      module,
      smartRead(
        module,
        router,
        "getFee(uint64,(bytes,bytes,(address,uint256)[],address,bytes)) returns (uint256)",
        [
          selector,
          [
            message.receiver,
            message.data,
            [[req.token, req.amount]],
            message.feeToken,
            message.extraArgs,
          ],
        ],
      ),
    );
    return {
      approvalTarget: router,
      actions: [
        encodeAction(router, "ccipSend", [selector, message], {
          abi: routerAbi,
          value: fee,
        }),
      ],
    };
  },

  async buildBridge(module, req, { report }) {
    const quote = req.quote ?? (await ccip.quote(module, req, report));
    const route = quote.route as {
      router: Address;
      selector: bigint;
      message: ReturnType<typeof buildMessage>;
      fee: bigint;
    };

    return {
      approvalTarget: route.router,
      actions: [
        {
          to: route.router,
          value: route.fee,
          data: encodeFunctionData({
            abi: routerAbi,
            functionName: "ccipSend",
            args: [route.selector, route.message],
          }),
        },
      ],
    };
  },

  async status(module, src): Promise<BridgeTransferStatus> {
    // Chainlink's API answers for any lane, a destination this module
    // does not send to included.
    if (!findCcipSend(src)) return "unknown";
    const message = await statusReading(
      module,
      fetchCcipMessage(src, module.context?.signal),
    );
    if (!message) return "unknown";
    if (message.status === "SUCCESS") return "done";
    if (message.status === "FAILED" || message.readyForManualExecution) {
      return "failed";
    }
    return "pending";
  },

  stepsAfterSend() {
    return 1;
  },

  async stage(module, src, sent) {
    if (!findCcipSend(src))
      throw new ErrorException("no CCIP message in the transaction");
    const links = { Message: explorerLink(src) };
    // Not in Chainlink's API yet: it is indexed a moment after it is sent.
    const message = await fetchCcipMessage(src, module.context?.signal);
    if (message?.status === "SUCCESS")
      return { over: 1, end: "done", detail: received(sent), links };
    if (message?.status === "FAILED" || message?.readyForManualExecution)
      return {
        over: 0,
        end: "failed",
        detail: phrase("Arrived but did not run. It needs a manual execution"),
        links,
      };
    return { over: 0, detail: phrase("On its way"), links };
  },

  async buildClaim(module, src) {
    const explorer = explorerLink(src);
    const message = await fetchCcipMessage(src, module.context?.signal);
    if (message?.status === "FAILED" || message?.readyForManualExecution) {
      throw new ErrorException(
        `this CCIP message reached the destination but did not execute; execute it manually from ${explorer}`,
      );
    }
    throw new ErrorException(
      `CCIP messages are executed by the DON on the destination chain; there is nothing to claim. Track it at ${explorer}`,
    );
  },

  relay: defineRelay({
    id: "ccip",
    name: "CCIP",
    events() {
      // Each lane has its OnRamp: `recognize` asks the router for it.
      return [
        { topic: CCIP_SEND_REQUESTED_TOPIC },
        { topic: CCIP_MESSAGE_SENT_TOPIC },
      ];
    },

    async recognize(module, log, ctx) {
      const dstChainId = findDestinationChain({
        chainId: ctx.srcChainId,
        hash: "0x",
        logs: [log as any],
      });
      const router = CCIP_ROUTER[ctx.srcChainId];
      if (dstChainId === undefined || dstChainId === ctx.srcChainId || !router)
        return undefined;
      // Any contract can log the same event, and its delivery credits tokens.
      const client = await module.getClient();
      const onRamp = await client
        .readContract({
          address: router,
          abi: routerAbi,
          functionName: "getOnRamp",
          args: [CCIP_SELECTORS[dstChainId]],
        })
        .catch((err) => {
          if (isChainFailure(err)) return undefined;
          throw err;
        });
      if (!onRamp || !isAddressEqual(onRamp, log.address)) return undefined;
      return { dstChainId, note: "simplified effect relay" };
    },

    /**
     * CCIP's real destination leg needs a commit root signed by the
     * Chainlink DON, which can't be forged on a fork. Simulate the
     * user-visible effect instead: credit the recipient with the
     * destination token.
     */
    async deliver(module, log, ctx): Promise<Action[]> {
      const transfer = decodeCcipTransfer(log);
      if (!transfer) {
        ctx.report.warn(
          "couldn't decode the CCIP token transfer from the source event; skipping the simulated delivery",
        );
        return [];
      }
      const destToken = transfer.onDestination
        ? transfer.token
        : await resolveDestinationToken(
            module,
            ctx.srcChainId,
            ctx.dstChainId,
            transfer.token,
          );
      ctx.report.warn(
        "CCIP delivery is simulated by crediting the recipient — the OffRamp is not executed",
      );
      return [addToken(destToken, transfer.recipient, transfer.amount)];
    },
  }),
};

// ── Log decoding helpers ─────────────────────────────────────────────────

function findCcipSend(src: SourceTx) {
  return src.logs.find((l) =>
    [CCIP_SEND_REQUESTED_TOPIC, CCIP_MESSAGE_SENT_TOPIC].some(
      (topic) => l.topics?.[0]?.toLowerCase() === topic.toLowerCase(),
    ),
  );
}

function findMessageId(src: SourceTx): Hex | undefined {
  const log = findCcipSend(src);
  if (!log) return undefined;
  // OnRamp 2.0's CCIPMessageSent indexes (destChainSelector, sender,
  // messageId); 1.5's CCIPSendRequested indexes nothing.
  return log.topics?.[3] as Hex | undefined;
}

function explorerLink(src: SourceTx): string {
  const messageId = findMessageId(src);
  return `https://ccip.chain.link/${messageId ? `msg/${messageId}` : `tx/${src.hash}`}`;
}

function findDestinationChain(src: {
  chainId: number;
  hash: Hex;
  logs: { topics?: readonly Hex[] }[];
}): number | undefined {
  const log = src.logs.find((l) =>
    [CCIP_SEND_REQUESTED_TOPIC, CCIP_MESSAGE_SENT_TOPIC].some(
      (topic) => l.topics?.[0]?.toLowerCase() === topic.toLowerCase(),
    ),
  );
  const selector = log?.topics?.[1];
  if (!selector) return undefined;
  return CCIP_SELECTOR_TO_CHAIN[BigInt(selector).toString()];
}

interface CcipTransfer {
  token: Address;
  recipient: Address;
  amount: bigint;
  /** `token` is already the destination chain's (2.0 messages say it). */
  onDestination?: boolean;
}

/** CCIP 1.5 OnRamp: CCIPSendRequested(EVM2EVMMessage). */
const evm2EvmMessageAbi = [
  {
    type: "event",
    name: "CCIPSendRequested",
    inputs: [
      {
        name: "message",
        type: "tuple",
        indexed: false,
        components: [
          { name: "sourceChainSelector", type: "uint64" },
          { name: "sender", type: "address" },
          { name: "receiver", type: "address" },
          { name: "sequenceNumber", type: "uint64" },
          { name: "gasLimit", type: "uint256" },
          { name: "strict", type: "bool" },
          { name: "nonce", type: "uint64" },
          { name: "feeToken", type: "address" },
          { name: "feeTokenAmount", type: "uint256" },
          { name: "data", type: "bytes" },
          {
            name: "tokenAmounts",
            type: "tuple[]",
            components: [
              { name: "token", type: "address" },
              { name: "amount", type: "uint256" },
            ],
          },
          { name: "sourceTokenData", type: "bytes[]" },
          { name: "messageId", type: "bytes32" },
        ],
      },
    ],
  },
] as const;

/**
 * Extract the (token, recipient, amount) triple the source message carries:
 * from a 2.0 OnRamp's `CCIPMessageSent` (every lane here), which names the
 * destination token itself, or from a 1.5 OnRamp's EVM2EVMMessage.
 */
export function decodeCcipTransfer(log: {
  topics: readonly Hex[];
  data: Hex;
}): CcipTransfer | undefined {
  if (log.topics[0]?.toLowerCase() === CCIP_MESSAGE_SENT_TOPIC) {
    try {
      const transfer = decodeCcipMessageSent(log).message.tokenTransfer;
      return transfer
        ? {
            token: transfer.destToken,
            recipient: transfer.tokenReceiver,
            amount: transfer.amount,
            onDestination: true,
          }
        : undefined;
    } catch {
      return undefined;
    }
  }
  try {
    const decoded = decodeEventLog({
      abi: evm2EvmMessageAbi,
      data: log.data,
      topics: log.topics as [Hex, ...Hex[]],
    });
    const message = (decoded.args as any).message;
    const first = message?.tokenAmounts?.[0];
    if (!first) return undefined;
    return {
      token: first.token as Address,
      recipient: message.receiver as Address,
      amount: BigInt(first.amount),
    };
  } catch {
    return undefined;
  }
}

const tokenAdminRegistryAbi = parseAbi([
  "function getPool(address token) view returns (address)",
]);
const poolAbi = parseAbi([
  "function getRemoteToken(uint64 remoteChainSelector) view returns (bytes)",
]);
const routerPoolAbi = parseAbi([
  "function getTokenAdminRegistry() view returns (address)",
]);

/**
 * Map a source token to its destination-chain counterpart via the CCIP
 * token pool's remote-token record, falling back to the same address.
 */
async function resolveDestinationToken(
  module: any,
  srcChainId: number,
  dstChainId: number,
  token: Address,
): Promise<Address> {
  try {
    const srcClient = await clientFor(module, srcChainId);
    const registry = (await srcClient.readContract({
      address: CCIP_ROUTER[srcChainId],
      abi: routerPoolAbi,
      functionName: "getTokenAdminRegistry",
    })) as Address;
    const pool = (await srcClient.readContract({
      address: registry,
      abi: tokenAdminRegistryAbi,
      functionName: "getPool",
      args: [token],
    })) as Address;
    const remote = (await srcClient.readContract({
      address: pool,
      abi: poolAbi,
      functionName: "getRemoteToken",
      args: [CCIP_SELECTORS[dstChainId]],
    })) as Hex;
    if (remote && remote.length >= 42) {
      return `0x${remote.slice(-40)}` as Address;
    }
  } catch (err) {
    rethrowUnanswered(err);
    // Pool lookups are best-effort; fall through.
  }
  return token;
}

export default ccip;
