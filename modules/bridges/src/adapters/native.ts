import type { Action, Module, ReceiptLog, RelayHandler } from "@evmcrispr/sdk";
import {
  chainLabel,
  clientFor,
  ErrorException,
  encodeAction,
  phrase,
} from "@evmcrispr/sdk";
import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import type { Address, Hex, Log } from "viem";
import {
  concatHex,
  decodeAbiParameters,
  decodeEventLog,
  encodeAbiParameters,
  encodeFunctionData,
  keccak256,
  pad,
  parseAbi,
  size,
  slice,
  stringToHex,
  toEventSelector,
  toFunctionSelector,
  toHex,
  zeroAddress,
} from "viem";
import { arbitrum, mainnet } from "viem/chains";
import {
  ARB_INBOX,
  ARB_L1_GATEWAY_ROUTER,
  ARB_L2_GATEWAY_ROUTER,
  ARB_OUTBOX,
  OP_L2_MESSAGE_PASSER,
  OP_L2_STANDARD_BRIDGE,
  OP_ROUTES,
  OP_TOKEN_PAIRS,
} from "../addresses";
import { received } from "../utils/phrases";
import {
  arbDelivery,
  arbDepositStage,
  buildArbDepositClaim,
  findArbDeposits,
  getArbDepositPhase,
} from "./lib/arbDeposit";
import {
  ARB_SYS,
  arbWithdrawalStage,
  buildArbWithdrawalClaim,
  claimUnconfirmed,
  getArbWithdrawalStatus,
  L2_TO_L1_TX_TOPIC,
} from "./lib/arbWithdrawal";
import {
  decodeOpaqueData,
  getOpDepositStatus,
  topicToAddress,
} from "./lib/opDeposit";
import { L2_MESSENGER, relayCheck, withdrawalCheck } from "./lib/opMessenger";
import {
  buildOpWithdrawalClaim,
  getOpWithdrawalStatus,
  opWithdrawalStage,
} from "./lib/opWithdrawal";
import { ESCROW_CODE, PORTAL_CODE } from "./lib/simulated-portal";
import type {
  BridgeAdapter,
  BridgeFeeQuote,
  BridgeRequest,
  BridgeTransferStatus,
  SmartBridgeRequest,
} from "./types";

const OP_L2_CHAINS = Object.keys(OP_ROUTES).map(Number);

const l1BridgeAbi = parseAbi([
  "function bridgeETHTo(address to, uint32 minGasLimit, bytes extraData) payable",
  "function bridgeERC20To(address localToken, address remoteToken, address to, uint256 amount, uint32 minGasLimit, bytes extraData)",
]);

const inboxAbi = parseAbi([
  "function depositEth() payable returns (uint256)",
  "function calculateRetryableSubmissionFee(uint256 dataLength, uint256 baseFee) view returns (uint256)",
]);

const gatewayRouterAbi = parseAbi([
  "function outboundTransfer(address token, address to, uint256 amount, uint256 maxGas, uint256 gasPriceBid, bytes data) payable returns (bytes)",
  "function getGateway(address token) view returns (address)",
  "function getOutboundCalldata(address token,address from,address to,uint256 amount,bytes data) view returns (bytes)",
]);

const l2GatewayAbi = parseAbi([
  "function finalizeInboundTransfer(address token, address from, address to, uint256 amount, bytes data)",
]);

export const TRANSACTION_DEPOSITED_TOPIC = toEventSelector(
  "TransactionDeposited(address,address,uint256,bytes)",
);
const OUTBOX_EXECUTED_TOPIC = toEventSelector(
  "OutBoxTransactionExecuted(address,address,uint256,uint256)",
);
export const INBOX_MESSAGE_DELIVERED_TOPIC = toEventSelector(
  "InboxMessageDelivered(uint256,bytes)",
);

const MESSAGE_PASSED_TOPIC = toEventSelector(
  "MessagePassed(uint256,address,address,uint256,uint256,bytes,bytes32)",
);

const messagePassedAbi = parseAbi([
  "event MessagePassed(uint256 indexed nonce, address indexed sender, address indexed target, uint256 value, uint256 gasLimit, bytes data, bytes32 withdrawalHash)",
]);

/** Where the portal keeps `l2Sender`: who the withdrawal it is finalizing
 *  comes from, and a placeholder the rest of the time. */
const PORTAL_L2_SENDER_SLOT = toHex(50, { size: 32 });
const PORTAL_NO_SENDER = "0x000000000000000000000000000000000000dEaD";

/**
 * What the portal does once it accepts a withdrawal's proof, for one made
 * on a fork, which no real proof covers: the portal calls its target, and
 * names its sender meanwhile.
 */
async function finalizeUnproven(
  module: Module,
  l2ChainId: number,
  log: ReceiptLog,
  claim: Parameters<RelayHandler["buildDelivery"]>[2]["claim"],
): Promise<Action[]> {
  const { portal } = OP_ROUTES[l2ChainId];
  const { args } = decodeEventLog({
    abi: messagePassedAbi,
    data: log.data,
    topics: log.topics as [Hex, ...Hex[]],
  });
  const client = await module.getClient();
  const slot = await client.getStorageAt({
    address: portal,
    slot: PORTAL_L2_SENDER_SLOT,
  });
  if (!slot || BigInt(slot) !== BigInt(PORTAL_NO_SENDER))
    throw new ErrorException(
      `the simulation does not know this version of the portal of ${chainLabel(l2ChainId)}, so it cannot finalize the withdrawal`,
    );
  if (claim?.collected) {
    if (!claim.standIn)
      throw new ErrorException(
        "This simulator cannot batch a portal withdrawal",
      );
    const message = encodeFunctionData({
      abi: parseAbi([
        "function deliver(uint256,address,address,uint256,bytes)",
      ]),
      args: [
        BigInt(claim.sequence),
        args.sender,
        args.target,
        args.value,
        args.data,
      ],
    });
    const id = keccak256(concatHex([portal, message]));
    const escrow = slice(id, 12);
    const shadow = slice(
      keccak256(concatHex([stringToHex("evmcrispr.sim.portal"), portal])),
      12,
    );
    claim.standIn(
      { address: portal, code: PORTAL_CODE, shadow },
      { address: escrow, code: ESCROW_CODE, balance: args.value },
    );
    const check = withdrawalCheck(args);
    const delivered = toEventSelector("Delivered(bytes32)");
    claim.confirmedBy((event) =>
      check
        ? event.address.toLowerCase() === check.address.toLowerCase() &&
          event.topics[0] === check.successTopic &&
          event.topics[1] === check.eventIdentifier
        : event.address.toLowerCase() === portal.toLowerCase() &&
          event.topics[0] === delivered &&
          event.topics[1] === id,
    );
    // Fund the message, never its recipient. The wallet calls the escrow
    // inside its batch, so the EVM rolls back the payout and spent flag.
    return [
      {
        to: escrow,
        data: encodeFunctionData({
          abi: parseAbi(["function forward(address,bytes)"]),
          args: [portal, message],
        }),
        receiptCheck: check,
      },
    ];
  }
  const setSender = (sender: Address): Action => ({
    type: "rpc",
    method: "sim_setStorageAt",
    params: [portal, PORTAL_L2_SENDER_SLOT, pad(sender, { size: 32 })],
  });
  return [
    // What it pays out may be kept elsewhere (a lockbox), and its gas.
    {
      type: "rpc",
      method: "sim_addNativeBalance",
      params: [portal, toHex(args.value + 10n ** 18n)],
    },
    setSender(args.sender),
    {
      from: portal,
      to: args.target,
      receiptCheck: withdrawalCheck(args),
      value: args.value,
      data: args.data,
      // Said, as the portal does: the messenger it calls takes a message
      // that ran out of gas for one to retry, which an estimate accepts.
      gas: args.gasLimit + 200_000n,
    },
    setSender(PORTAL_NO_SENDER),
  ];
}

const ARB_RETRYABLE_MAX_GAS = 300_000n;

type Route =
  | { kind: "op-deposit"; l2ChainId: number }
  | { kind: "op-withdrawal"; l2ChainId: number }
  | { kind: "arb-deposit" }
  | { kind: "arb-withdrawal" };

function routeFor(srcChainId: number, dstChainId: number): Route | undefined {
  if (srcChainId === mainnet.id && OP_L2_CHAINS.includes(dstChainId)) {
    return { kind: "op-deposit", l2ChainId: dstChainId };
  }
  if (OP_L2_CHAINS.includes(srcChainId) && dstChainId === mainnet.id) {
    return { kind: "op-withdrawal", l2ChainId: srcChainId };
  }
  if (srcChainId === mainnet.id && dstChainId === arbitrum.id) {
    return { kind: "arb-deposit" };
  }
  if (srcChainId === arbitrum.id && dstChainId === mainnet.id) {
    return { kind: "arb-withdrawal" };
  }
  return undefined;
}

async function arbRetryableFees(
  module: Module,
  req: SmartBridgeRequest,
): Promise<{
  gateway: Address;
  nativeFee: bigint;
  maxSubmissionCost: bigint;
  gasPriceBid: bigint;
}> {
  const l1 = await module.getClient();
  const gateway = await l1.readContract({
    address: ARB_L1_GATEWAY_ROUTER,
    abi: gatewayRouterAbi,
    functionName: "getGateway",
    args: [req.token],
  });
  if (gateway === zeroAddress)
    throw new ErrorException(`No Arbitrum gateway for ${req.token}`);
  // The ticket pays for the actual L2 call, including any token metadata
  // the gateway appends. Live recipients and amounts each occupy one word.
  const call = await l1.readContract({
    address: gateway,
    abi: gatewayRouterAbi,
    functionName: "getOutboundCalldata",
    args: [
      req.token,
      req.from,
      isRuntimeValue(req.recipient) ? req.from : req.recipient,
      isRuntimeValue(req.amount) ? 1n : req.amount,
      "0x",
    ],
  });
  const block = await l1.getBlock();
  const baseFee = block.baseFeePerGas ?? 1_000_000_000n;
  const maxSubmissionCost = (await l1.readContract({
    address: ARB_INBOX,
    abi: inboxAbi,
    functionName: "calculateRetryableSubmissionFee",
    args: [BigInt(size(call)), baseFee],
  })) as bigint;

  const l2 = await clientFor(module, arbitrum.id);
  const gasPriceBid = await l2.getGasPrice();
  return {
    gateway,
    maxSubmissionCost,
    gasPriceBid,
    nativeFee: maxSubmissionCost + ARB_RETRYABLE_MAX_GAS * gasPriceBid,
  };
}

function remoteToken(
  req: Pick<BridgeRequest, "token" | "srcChainId" | "dstChainId">,
  l2ChainId: number,
  opts: Record<string, unknown>,
): Address {
  const override = opts["remote-token"] as Address | undefined;
  if (override) return override;
  const depositing = req.srcChainId === mainnet.id;
  for (const [l1, l2] of Object.entries(OP_TOKEN_PAIRS[l2ChainId] ?? {})) {
    const local = depositing ? l1 : l2;
    if (local.toLowerCase() === req.token.toLowerCase())
      return depositing ? l2 : (l1 as Address);
  }
  throw new ErrorException(
    `unknown counterpart of ${req.token} on ${chainLabel(req.dstChainId)}; pass --remote-token <address>`,
  );
}

const native: BridgeAdapter = {
  name: "NativeBridge",
  label: "native",
  kind: "onchain",

  supports(srcChainId, dstChainId, token) {
    const route = routeFor(srcChainId, dstChainId);
    if (!route) return false;
    // CCIP/LZ handle arbitrary tokens; the canonical bridges only carry the
    // native asset and tokens with a registered counterpart, but the ERC-20
    // path accepts --remote-token, so any token is potentially bridgeable.
    void token;
    return true;
  },

  requiresClaim(srcChainId, dstChainId) {
    const route = routeFor(srcChainId, dstChainId);
    return route?.kind === "op-withdrawal" || route?.kind === "arb-withdrawal";
  },

  async quote(module, req, report): Promise<BridgeFeeQuote> {
    const route = routeFor(req.srcChainId, req.dstChainId);
    if (!route) {
      throw new ErrorException(
        `NativeBridge doesn't serve the ${chainLabel(req.srcChainId)} → ${chainLabel(req.dstChainId)} lane`,
      );
    }

    if (route.kind === "arb-deposit" && req.token !== zeroAddress) {
      const { nativeFee } = await arbRetryableFees(module, req);
      return { tokenFee: 0n, nativeFee, amountOut: req.amount };
    }

    if (route.kind === "op-withdrawal" || route.kind === "arb-withdrawal") {
      report.warn(
        "canonical withdrawals take days (about 7 on OP Mainnet and Arbitrum, 1 to 5 on Base); finalize them with bridges:claim <tx-hash> after switching to mainnet",
      );
    }

    return { tokenFee: 0n, nativeFee: 0n, amountOut: req.amount };
  },

  async buildBridge(module, req, ctx) {
    return native.buildSmartBridge!(module, req, ctx);
  },

  async buildSmartBridge(module, req, { opts }) {
    const route = routeFor(req.srcChainId, req.dstChainId);
    if (!route) {
      throw new ErrorException(
        `NativeBridge doesn't serve the ${chainLabel(req.srcChainId)} → ${chainLabel(req.dstChainId)} lane`,
      );
    }
    const isNative = req.token === zeroAddress;

    switch (route.kind) {
      case "op-deposit": {
        const { l1Bridge } = OP_ROUTES[route.l2ChainId];
        if (isNative) {
          return {
            actions: [
              encodeAction(
                l1Bridge,
                "bridgeETHTo(address,uint32,bytes)",
                [req.recipient, "200000", "0x"],
                { value: req.amount },
              ),
            ],
          };
        }
        return {
          approvalTarget: l1Bridge,
          actions: [
            encodeAction(
              l1Bridge,
              "bridgeERC20To",
              [
                req.token,
                remoteToken(req, route.l2ChainId, opts),
                req.recipient,
                req.amount,
                200000,
                "0x",
              ],
              { abi: l1BridgeAbi },
            ),
          ],
        };
      }

      case "op-withdrawal": {
        if (isNative) {
          return {
            actions: [
              encodeAction(
                OP_L2_STANDARD_BRIDGE,
                "bridgeETHTo(address,uint32,bytes)",
                [req.recipient, "200000", "0x"],
                { value: req.amount },
              ),
            ],
          };
        }
        return {
          approvalTarget: OP_L2_STANDARD_BRIDGE,
          actions: [
            encodeAction(
              OP_L2_STANDARD_BRIDGE,
              "bridgeERC20To",
              [
                req.token,
                remoteToken(req, route.l2ChainId, opts),
                req.recipient,
                req.amount,
                200000,
                "0x",
              ],
              { abi: l1BridgeAbi },
            ),
          ],
        };
      }

      case "arb-deposit": {
        if (isNative) {
          if (
            isRuntimeValue(req.recipient) ||
            req.recipient.toLowerCase() !== req.from.toLowerCase()
          ) {
            throw new ErrorException(
              "Arbitrum ETH deposits credit the sender's own address; drop --receiver, or bridge WETH with --using Across",
            );
          }
          return {
            actions: [
              encodeAction(ARB_INBOX, "depositEth()", [], {
                value: req.amount,
              }),
            ],
          };
        }
        const { gateway, nativeFee, maxSubmissionCost, gasPriceBid } =
          await arbRetryableFees(module, req);
        return {
          // The gateway (not the router) pulls the tokens.
          approvalTarget: gateway,
          actions: [
            encodeAction(
              ARB_L1_GATEWAY_ROUTER,
              "outboundTransfer",
              [
                req.token,
                req.recipient,
                req.amount,
                ARB_RETRYABLE_MAX_GAS,
                gasPriceBid,
                encodeAbiParameters(
                  [{ type: "uint256" }, { type: "bytes" }],
                  [maxSubmissionCost, "0x"],
                ),
              ],
              { abi: gatewayRouterAbi, value: nativeFee },
            ),
          ],
        };
      }

      case "arb-withdrawal": {
        if (isNative) {
          // ArbSys.withdrawEth
          return {
            actions: [
              encodeAction(
                "0x0000000000000000000000000000000000000064",
                "withdrawEth(address)",
                [req.recipient],
                { value: req.amount },
              ),
            ],
          };
        }
        return {
          actions: [
            encodeAction(
              ARB_L2_GATEWAY_ROUTER,
              "outboundTransfer",
              [req.token, req.recipient, req.amount, 0n, 0n, "0x"],
              { abi: gatewayRouterAbi },
            ),
          ],
        };
      }
    }
  },

  groupsTransfers(src, transfers) {
    // Only the Arbitrum deposit path computes a phase for each message
    // and redeems every open ticket. Mixed destinations stay ambiguous.
    if (
      src.chainId !== mainnet.id ||
      !transfers.every(
        (log) => log.address.toLowerCase() === ARB_INBOX.toLowerCase(),
      )
    )
      return false;
    try {
      const deposits = findArbDeposits(src.logs);
      return (
        deposits.length === transfers.length &&
        new Set(
          deposits.map((d) => (d.kind === "eth" ? d.l2TxHash : d.ticketId)),
        ).size === transfers.length
      );
    } catch {
      return false;
    }
  },

  async status(module, src): Promise<BridgeTransferStatus> {
    if (OP_L2_CHAINS.includes(src.chainId)) {
      return getOpWithdrawalStatus(module, src.chainId, src.hash);
    }
    if (src.chainId === arbitrum.id) {
      return getArbWithdrawalStatus(module, src.logs);
    }
    // A deposit from Ethereum, read on the chain it goes to.
    const arb = await getArbDepositPhase(module, src.logs).catch(() => null);
    if (arb === null) return "unknown";
    if (arb) {
      return arb.phase === "redeemable" ? "claimable" : arb.phase;
    }
    return getOpDepositStatus(module, src);
  },

  stepsAfterSend(srcChainId, dstChainId) {
    const route = routeFor(srcChainId, dstChainId);
    // Provable, proven and finalized; or confirmed and executed.
    if (route?.kind === "op-withdrawal") return 3;
    return route?.kind === "arb-withdrawal" ? 2 : 1;
  },

  async stage(module, src, sent) {
    if (OP_L2_CHAINS.includes(src.chainId))
      return opWithdrawalStage(module, src.chainId, src.hash, sent);
    if (src.chainId === arbitrum.id)
      return arbWithdrawalStage(module, src.logs, sent);
    const arb = await arbDepositStage(module, src.logs, sent);
    if (arb) return arb;
    const status = await getOpDepositStatus(module, src);
    const on = chainLabel(sent.dstChainId);
    switch (status) {
      case "done":
        return { over: 1, end: "done", detail: received(sent) };
      case "failed":
        return {
          over: 0,
          end: "failed",
          detail: phrase(
            "Arrived but did not run. It can be replayed on $chain",
            {
              chain: on,
            },
          ),
        };
      case "pending":
        return {
          over: 0,
          detail: phrase("On its way to $chain", { chain: on }),
        };
      default:
        throw new ErrorException(`could not read the deposit on ${on}`);
    }
  },

  async buildClaim(module, src, dstChainId) {
    // A token deposit to Arbitrum whose automatic redeem failed: redeem
    // its ticket there.
    if (src.chainId === mainnet.id && dstChainId === arbitrum.id) {
      return buildArbDepositClaim(module, src.logs);
    }
    if (dstChainId !== mainnet.id) {
      throw new ErrorException(
        "only canonical withdrawals to mainnet need a claim; deposits are delivered automatically",
      );
    }
    if (OP_L2_CHAINS.includes(src.chainId)) {
      return buildOpWithdrawalClaim(module, src.chainId, src.hash);
    }
    if (src.chainId === arbitrum.id) {
      return buildArbWithdrawalClaim(module, src.chainId, src.logs);
    }
    throw new ErrorException(
      `no canonical withdrawal found in transaction ${src.hash}`,
    );
  },

  relayHandler: {
    id: "native",
    name: "canonical bridge",

    sourceEvents(srcChainId) {
      if (srcChainId === mainnet.id) {
        return [
          // OP Stack deposits (one portal per L2).
          ...Object.values(OP_ROUTES).map((route) => ({
            topic: TRANSACTION_DEPOSITED_TOPIC,
            address: route.portal,
          })),
          // Both ETH deposits and token gateway tickets go through the Inbox.
          { topic: INBOX_MESSAGE_DELIVERED_TOPIC, address: ARB_INBOX },
        ];
      }
      if (OP_L2_CHAINS.includes(srcChainId))
        return [{ topic: MESSAGE_PASSED_TOPIC, address: OP_L2_MESSAGE_PASSER }];
      if (srcChainId === arbitrum.id)
        return [{ topic: L2_TO_L1_TX_TOPIC, address: ARB_SYS }];
      return [];
    },

    async parse(log, { txLogs }) {
      const topic = log.topics[0]?.toLowerCase();
      if (
        topic === MESSAGE_PASSED_TOPIC.toLowerCase() ||
        topic === L2_TO_L1_TX_TOPIC.toLowerCase()
      )
        return { dstChainId: mainnet.id, note: "withdrawal", claim: true };
      if (topic === TRANSACTION_DEPOSITED_TOPIC.toLowerCase()) {
        const l2ChainId = OP_L2_CHAINS.find(
          (id) =>
            OP_ROUTES[id].portal.toLowerCase() === log.address.toLowerCase(),
        );
        if (l2ChainId === undefined) return null;
        return { dstChainId: l2ChainId, note: "OP Stack deposit" };
      }
      if (topic === INBOX_MESSAGE_DELIVERED_TOPIC.toLowerCase()) {
        const delivery = arbDelivery(log, txLogs);
        if (
          !delivery ||
          (delivery.kind === "retryable" &&
            !delivery.data.startsWith(toFunctionSelector(l2GatewayAbi[0])))
        )
          return null;
        return { dstChainId: arbitrum.id, note: "Arbitrum deposit" };
      }
      return null;
    },

    /** Replay the derived destination transaction the sequencer would run. */
    async buildDelivery(module, log, ctx): Promise<Action[]> {
      const topic = log.topics[0]?.toLowerCase();

      if (topic === MESSAGE_PASSED_TOPIC.toLowerCase())
        return finalizeUnproven(module, ctx.srcChainId, log, ctx.claim);
      if (topic === L2_TO_L1_TX_TOPIC.toLowerCase()) {
        // L2ToL1Tx indexes the position. The Outbox logs it in the
        // transactionIndex word when the claim actually executes.
        ctx.claim?.confirmedBy(
          (event) =>
            event.address.toLowerCase() === ARB_OUTBOX.toLowerCase() &&
            event.topics[0]?.toLowerCase() === OUTBOX_EXECUTED_TOPIC &&
            event.data.toLowerCase() === log.topics[3].toLowerCase(),
        );
        return claimUnconfirmed([log as Log]);
      }

      if (topic === TRANSACTION_DEPOSITED_TOPIC.toLowerCase()) {
        // TransactionDeposited(address indexed from, address indexed to,
        //                      uint256 indexed version, bytes opaqueData)
        const from = topicToAddress(log.topics[1]);
        const to = topicToAddress(log.topics[2]);
        const [opaqueData] = decodeAbiParametersBytes(log.data);
        const deposit = decodeOpaqueData(opaqueData);

        const actions: Action[] = [];
        if (deposit.mint > 0n) {
          actions.push({
            type: "rpc",
            method: "sim_addNativeBalance",
            params: [from, toHex(deposit.mint)],
          });
        }
        actions.push({
          from,
          to,
          value: deposit.value,
          data: deposit.data,
          gas: deposit.gasLimit,
          ...(to.toLowerCase() === L2_MESSENGER
            ? { receiptCheck: relayCheck(to, deposit.data) }
            : {}),
        });
        return actions;
      }

      const deposit = arbDelivery(log, ctx.txLogs);
      if (!deposit) throw new ErrorException("No matching Arbitrum deposit");
      if (deposit.kind === "eth") {
        return [
          {
            type: "rpc",
            method: "sim_addNativeBalance",
            params: [deposit.to, toHex(deposit.value)],
          },
        ];
      }

      const { from, to, value, data } = deposit;
      return [
        {
          type: "rpc",
          method: "sim_addNativeBalance",
          params: [from, toHex(value + 10n ** 18n)],
        },
        { from, to, value, data },
      ];
    },
  },
};

/** abi.decode(data, (bytes)) for single-bytes event payloads. */
function decodeAbiParametersBytes(data: Hex): [Hex] {
  return decodeAbiParameters([{ type: "bytes" }], data) as [Hex];
}

export default native;
