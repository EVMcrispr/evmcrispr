import type { Action } from "@evmcrispr/sdk";
import {
  activeSimMode,
  chainLabel,
  compactAmount,
  ErrorException,
  encodeAction,
  phrase,
  requireLive,
  wholeBytes,
} from "@evmcrispr/sdk";
import { isRuntimeValue, type Live } from "@evmcrispr/sdk/onchain";
import type { Address, Hex } from "viem";
import {
  concatHex,
  encodeFunctionData,
  formatUnits,
  keccak256,
  parseAbi,
  toEventSelector,
  toHex,
  zeroHash,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  CCTP_DOMAIN_TO_CHAIN,
  CCTP_DOMAINS,
  CCTP_FINALITY_FINALIZED,
  CCTP_MESSAGE_TRANSMITTER_V2,
  CCTP_TOKEN_MESSENGER_V2,
  USDC,
} from "../addresses";
import { received } from "../utils/phrases";
import type { SourceTx } from "../utils/receipts";
import {
  addressToBytes32,
  bytes32ToAddress,
  decodeCctpBurnBody,
  decodeCctpMessage,
  decodeMessageSentLog,
  patchCctpMessage,
  sameCctpBurn,
} from "./lib/cctpMessage";
import {
  fetchIrisMessages,
  IRIS_DELAY_REASONS,
  requestReattestation,
} from "./lib/irisApi";
import type {
  BridgeAdapter,
  BridgeFeeQuote,
  BridgeTransferStatus,
} from "./types";

export const MESSAGE_SENT_TOPIC = toEventSelector("MessageSent(bytes)");

const transmitterAbi = parseAbi([
  "function attesterManager() view returns (address)",
  "function signatureThreshold() view returns (uint256)",
  "function enableAttester(address attester)",
  "function isEnabledAttester(address attester) view returns (bool)",
  "function receiveMessage(bytes message, bytes attestation) returns (bool)",
  "function usedNonces(bytes32 nonce) view returns (uint256)",
]);

const GAS_STIPEND = toHex(10n ** 18n);

const MESSAGE_RECEIVED_TOPIC = toEventSelector(
  "MessageReceived(address,uint32,bytes32,bytes32,uint32,bytes)",
);

function assertUsdcLane(
  srcChainId: number,
  dstChainId: number,
  token: Address,
): void {
  if (!supportsLane(srcChainId, dstChainId)) {
    throw new ErrorException(
      `CCTPv2 doesn't serve the ${chainLabel(srcChainId)} → ${chainLabel(dstChainId)} lane`,
    );
  }
  if (token.toLowerCase() !== USDC[srcChainId].toLowerCase()) {
    throw new ErrorException(
      `CCTPv2 only bridges native USDC (${USDC[srcChainId]} on ${chainLabel(srcChainId)}), got ${token}`,
    );
  }
}

function supportsLane(srcChainId: number, dstChainId: number): boolean {
  return (
    srcChainId !== dstChainId &&
    srcChainId in CCTP_DOMAINS &&
    dstChainId in CCTP_DOMAINS
  );
}

function findMessageSent(src: SourceTx): Hex | undefined {
  const log = src.logs.find(
    (l) =>
      l.topics?.[0]?.toLowerCase() === MESSAGE_SENT_TOPIC.toLowerCase() &&
      l.address.toLowerCase() === CCTP_MESSAGE_TRANSMITTER_V2.toLowerCase(),
  );
  return log ? decodeMessageSentLog(log.data as Hex) : undefined;
}

type CctpTransfer = { dstChainId: number } & (
  | { kind: "pending"; delayReason?: string }
  | { kind: "received" }
  | {
      kind: "attested";
      nonce: Hex;
      message: Hex;
      attestation: Hex;
      /** The attestation's `expirationBlock` passed on the destination. */
      expired: boolean;
    }
);

/**
 * Where a CCTP transfer stands, read the way Circle documents it: the
 * attestation service gives the message with the nonce it assigned (the
 * source event carries zero, and `usedNonces(0)` is set on every chain),
 * and the destination's `usedNonces` tells whether it was received.
 */
async function readCctpTransfer(
  module: Parameters<BridgeAdapter["status"]>[0],
  src: SourceTx,
): Promise<CctpTransfer> {
  const sent = findMessageSent(src);
  if (!sent) {
    throw new ErrorException(
      `transaction ${src.hash} contains no CCTP MessageSent event`,
    );
  }
  const decoded = decodeCctpMessage(sent);
  if (decoded.sourceDomain !== CCTP_DOMAINS[src.chainId])
    throw new ErrorException("CCTP message does not match the source chain");
  const dstChainId = CCTP_DOMAIN_TO_CHAIN[decoded.destinationDomain];
  if (dstChainId === undefined) {
    throw new ErrorException(
      `this CCTP transfer goes to domain ${decoded.destinationDomain}, which has no chain here`,
    );
  }
  const signal = module.context?.signal;
  const messages = await fetchIrisMessages(
    decoded.sourceDomain,
    src.hash,
    signal,
  );
  const matches = messages.filter((m) => sameCctpBurn(sent, m.message));
  if (matches.length > 1)
    throw new ErrorException("Several CCTP messages match this burn");
  const [iris] = matches;
  if (!iris && messages.some((m) => m.status === "complete"))
    throw new ErrorException(
      "Circle's attestation does not match the source burn",
    );
  if (
    iris?.status !== "complete" ||
    !iris.attestation ||
    iris.attestation === "PENDING"
  ) {
    return {
      kind: "pending",
      dstChainId,
      delayReason: iris?.delayReason ?? undefined,
    };
  }

  const attested = decodeCctpMessage(iris.message);
  if (attested.nonce === zeroHash || wholeBytes(iris.attestation) === "0x")
    throw new ErrorException("Circle returned an incomplete CCTP attestation");
  const burn = decodeCctpBurnBody(attested.messageBody);
  if (
    burn.feeExecuted > burn.maxFee ||
    attested.finalityThresholdExecuted < attested.minFinalityThreshold
  )
    throw new ErrorException(
      "Circle's attestation does not meet the burn's fee and finality limits",
    );
  const { clientFor } = await import("@evmcrispr/sdk");
  const dst = await clientFor(module, dstChainId);
  const used = await dst.readContract({
    address: CCTP_MESSAGE_TRANSMITTER_V2,
    abi: transmitterAbi,
    functionName: "usedNonces",
    args: [attested.nonce],
  });
  if (used !== 0n) return { kind: "received", dstChainId };

  const { expirationBlock } = burn;
  let expired = false;
  if (expirationBlock !== 0n) {
    // On Arbitrum it is an Ethereum block: what `block.number` is there.
    const clock = dstChainId === 42161 ? await clientFor(module, 1) : dst;
    expired = (await clock.getBlockNumber()) >= expirationBlock;
  }
  return {
    kind: "attested",
    dstChainId,
    nonce: attested.nonce,
    message: iris.message,
    attestation: iris.attestation,
    expired,
  };
}

const cctp: BridgeAdapter = {
  name: "CCTPv2",
  label: "CCTP",
  kind: "onchain",

  supports(srcChainId, dstChainId, token) {
    if (!supportsLane(srcChainId, dstChainId)) return false;
    if (token === undefined) return true;
    return token.toLowerCase() === USDC[srcChainId]?.toLowerCase();
  },

  requiresClaim() {
    return true;
  },

  async quote(_module, req): Promise<BridgeFeeQuote> {
    assertUsdcLane(req.srcChainId, req.dstChainId, req.token);
    // Standard (fully-finalized) transfers burn and mint 1:1 with no fee.
    return { tokenFee: 0n, nativeFee: 0n, amountOut: req.amount };
  },

  async buildSmartBridge(_module, req) {
    assertUsdcLane(req.srcChainId, req.dstChainId, req.token);
    return {
      approvalTarget: CCTP_TOKEN_MESSENGER_V2,
      actions: [
        encodeAction(
          CCTP_TOKEN_MESSENGER_V2,
          "depositForBurn(uint256,uint32,bytes32,address,bytes32,uint256,uint32)",
          [
            req.amount,
            String(CCTP_DOMAINS[req.dstChainId]),
            isRuntimeValue(req.recipient)
              ? ({
                  ...req.recipient,
                  abiType: { type: "bytes32" },
                } as Live)
              : addressToBytes32(req.recipient),
            req.token,
            addressToBytes32(
              "0x0000000000000000000000000000000000000000", // any caller may deliver
            ),
            "0", // maxFee: standard transfers are free
            String(CCTP_FINALITY_FINALIZED),
          ],
        ),
      ],
    };
  },
  async buildBridge(_module, req) {
    assertUsdcLane(req.srcChainId, req.dstChainId, req.token);
    return {
      approvalTarget: CCTP_TOKEN_MESSENGER_V2,
      actions: [
        encodeAction(
          CCTP_TOKEN_MESSENGER_V2,
          "depositForBurn(uint256,uint32,bytes32,address,bytes32,uint256,uint32)",
          [
            req.amount.toString(),
            String(CCTP_DOMAINS[req.dstChainId]),
            addressToBytes32(req.recipient),
            req.token,
            addressToBytes32(
              "0x0000000000000000000000000000000000000000", // any caller may deliver
            ),
            "0", // maxFee: standard transfers are free
            String(CCTP_FINALITY_FINALIZED),
          ],
        ),
      ],
    };
  },

  async status(module, src): Promise<BridgeTransferStatus> {
    if (!findMessageSent(src)) return "unknown";
    try {
      const transfer = await readCctpTransfer(module, src);
      if (transfer.kind === "received") return "done";
      return transfer.kind === "attested" ? "claimable" : "pending";
    } catch {
      module.context?.signal?.throwIfAborted();
      return "unknown";
    }
  },

  stepsAfterSend() {
    return 2;
  },

  async stage(module, src, sent) {
    const transfer = await readCctpTransfer(module, src);
    if (transfer.kind === "received")
      return { over: 2, end: "done", detail: received(sent) };
    if (transfer.kind === "attested")
      return {
        over: 1,
        end: "done",
        detail: phrase(
          "Attested. Run `bridges:claim` on $chain to receive it",
          { chain: chainLabel(transfer.dstChainId) },
        ),
      };
    const { delayReason } = transfer;
    return {
      over: 0,
      detail: delayReason
        ? phrase("Delayed: $reason", {
            reason: IRIS_DELAY_REASONS[delayReason] ?? delayReason,
          })
        : phrase("Waiting for Circle's attestation"),
    };
  },

  async buildClaim(module, src, dstChainId, options) {
    const transfer = await readCctpTransfer(module, src);
    if (transfer.dstChainId !== dstChainId) {
      throw new ErrorException(
        `this CCTP transfer targets ${chainLabel(transfer.dstChainId)}; switch to it before claiming`,
      );
    }
    if (transfer.kind === "received") {
      throw new ErrorException(
        `this transfer was already received on ${chainLabel(dstChainId)}`,
      );
    }
    if (transfer.kind === "pending") {
      const why = transfer.delayReason
        ? `: ${IRIS_DELAY_REASONS[transfer.delayReason] ?? transfer.delayReason}`
        : "";
      throw new ErrorException(
        `Circle hasn't attested this transfer yet${why}. Poll @bridges:status and retry.`,
      );
    }
    if (transfer.expired) {
      // Asking Circle to sign is a real request: not made by a simulation.
      if (activeSimMode(module))
        throw new ErrorException(
          "Circle's attestation for this transfer expired before it was received. Claim it outside the simulation: that asks Circle to sign it again.",
        );
      if (!options?.allowReattestation)
        throw new ErrorException(
          "Circle's attestation expired. Run the claim directly outside a batch to request a new one.",
        );
      requireLive(module, "Asking Circle to sign a transfer again");
      await requestReattestation(transfer.nonce, module.context?.signal);
      throw new ErrorException(
        "Circle's attestation for this transfer expired before it was received, so Circle was asked to sign it again. Claim again once @bridges:status reports claimable.",
      );
    }
    const { amount } = decodeCctpBurnBody(
      decodeCctpMessage(transfer.message).messageBody,
    );
    return {
      actions: [
        encodeAction(
          CCTP_MESSAGE_TRANSMITTER_V2,
          "receiveMessage(bytes,bytes)",
          [transfer.message, transfer.attestation],
        ),
      ],
      step: { does: "receive it", noun: "claim" },
      before: 2,
      amount: `${compactAmount(formatUnits(amount, 6))} USDC`,
    };
  },

  relayHandler: {
    id: "cctp-v2",
    name: "CCTP",
    sourceEvents() {
      return [
        { topic: MESSAGE_SENT_TOPIC, address: CCTP_MESSAGE_TRANSMITTER_V2 },
      ];
    },

    async parse(log) {
      const decoded = decodeCctpMessage(decodeMessageSentLog(log.data));
      const dstChainId = CCTP_DOMAIN_TO_CHAIN[decoded.destinationDomain];
      if (dstChainId === undefined) return null;
      const burn = decodeCctpBurnBody(decoded.messageBody);
      return {
        dstChainId,
        note: `${burn.amount} USDC to ${bytes32ToAddress(burn.mintRecipient)}`,
        claim: true,
      };
    },

    /**
     * Mock Circle's attestation on the destination fork: enable local
     * attesters (impersonating the attester manager), fill the fields the
     * off-chain attester would (nonce, executed finality), sign the message
     * locally, and drive the REAL receiveMessage verify → mint path.
     */
    async buildDelivery(module, log, { claim }): Promise<Action[]> {
      const sourceMessage = decodeMessageSentLog(log.data);
      const source = decodeCctpMessage(sourceMessage);
      if (!claim) throw new ErrorException("CCTP delivery requires a claim");
      // A retry is the same burn. Give it the same nonce, including when
      // two copies are prepared before the first one is sent.
      const nonce = keccak256(
        concatHex([sourceMessage, toHex(claim.sequence, { size: 8 })]),
      );
      claim.confirmedBy(
        (event) =>
          event.address.toLowerCase() ===
            CCTP_MESSAGE_TRANSMITTER_V2.toLowerCase() &&
          event.topics[0]?.toLowerCase() === MESSAGE_RECEIVED_TOPIC &&
          event.topics[2]?.toLowerCase() === nonce,
      );
      const message = patchCctpMessage(sourceMessage, {
        nonce,
        finalityThresholdExecuted: Math.max(
          source.minFinalityThreshold,
          CCTP_FINALITY_FINALIZED,
        ),
      });
      const client = await module.getClient();

      const attesterManager = (await client.readContract({
        address: CCTP_MESSAGE_TRANSMITTER_V2,
        abi: transmitterAbi,
        functionName: "attesterManager",
      })) as Address;
      const threshold = (await client.readContract({
        address: CCTP_MESSAGE_TRANSMITTER_V2,
        abi: transmitterAbi,
        functionName: "signatureThreshold",
      })) as bigint;

      // As many as the transmitter asks for, in the order it wants them:
      // its threshold stays, so a real attestation still works on the fork.
      const attesters = Array.from({ length: Number(threshold) }, (_, i) =>
        privateKeyToAccount(keccak256(toHex(`mock attester ${i}`))),
      ).sort((a, b) => (BigInt(a.address) < BigInt(b.address) ? -1 : 1));
      const hash = keccak256(message);
      const attestation = concatHex(
        await Promise.all(attesters.map((a) => a.sign({ hash }))),
      );

      const actions: Action[] = [
        // Gas for the impersonated sender.
        {
          type: "rpc",
          method: "sim_addNativeBalance",
          params: [attesterManager, GAS_STIPEND],
        },
      ];
      for (const { address } of attesters) {
        const enabled = await client.readContract({
          address: CCTP_MESSAGE_TRANSMITTER_V2,
          abi: transmitterAbi,
          functionName: "isEnabledAttester",
          args: [address],
        });
        if (enabled) continue;
        actions.push({
          to: CCTP_MESSAGE_TRANSMITTER_V2,
          from: attesterManager,
          data: encodeFunctionData({
            abi: transmitterAbi,
            functionName: "enableAttester",
            args: [address],
          }),
        });
      }
      // The claim itself, which the script sends.
      actions.push({
        to: CCTP_MESSAGE_TRANSMITTER_V2,
        data: encodeFunctionData({
          abi: transmitterAbi,
          functionName: "receiveMessage",
          args: [message, attestation],
        }),
      });
      return actions;
    },
  },
};

export default cctp;
