import type { Entry } from "@evmcrispr/sdk/host";
import { getTransports } from "@evmcrispr/test-utils";
import { boxListener, evml, Interpreter } from "@evmcrispr/test-utils/evml";
import type { Hex } from "viem";
import { custom, encodeAbiParameters, toHex } from "viem";
import { base, mainnet } from "viem/chains";
import {
  addressToBytes32,
  patchCctpMessage,
} from "../../src/adapters/lib/cctpMessage";
import {
  CCTP_MESSAGE_TRANSMITTER,
  CCTP_TOKEN_MESSENGER,
  USDC_MAINNET,
} from "../fixtures";

/**
 * A settled CCTP burn (mainnet → Base) served through a stub transport, so
 * the claim and status paths can be exercised against a genuine-shaped
 * source receipt without executing a fork.
 */

export const MESSAGE_SENT_TOPIC =
  "0x8c5261668696ce22758910d05bab8f186d6eb247ceac2af2e82c7dc17669b036";
export const BURN_HASH = `0x${"11".repeat(32)}` as Hex;
export const ACCOUNT = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
export const AMOUNT = 100_000_000n;
/** Base's CCTP domain — where this burn is headed. */
export const DEST_DOMAIN = 6;

function u32(value: number) {
  return value.toString(16).padStart(8, "0");
}
function u256(value: bigint) {
  return value.toString(16).padStart(64, "0");
}

/** A CCTP v2 MessageV2 burning USDC from mainnet to Base. */
function buildMessage(): Hex {
  const body =
    u32(1) +
    addressToBytes32(USDC_MAINNET).slice(2) +
    addressToBytes32(ACCOUNT).slice(2) +
    u256(AMOUNT) +
    addressToBytes32(ACCOUNT).slice(2) +
    u256(0n) +
    u256(0n);
  const header =
    u32(1) +
    u32(0) + // source domain: mainnet
    u32(DEST_DOMAIN) +
    "00".repeat(32) + // nonce: assigned off-chain in v2
    addressToBytes32(CCTP_TOKEN_MESSENGER).slice(2) +
    addressToBytes32(CCTP_TOKEN_MESSENGER).slice(2) +
    "00".repeat(32) + // destinationCaller: any
    u32(2000) +
    u32(0);
  // viem returns calldata lowercased, so keep the fixture comparable.
  return `0x${header}${body}`.toLowerCase() as Hex;
}

export const MESSAGE = buildMessage();

/** The nonce Circle assigns when it attests (the burn emits zero). */
export const CIRCLE_NONCE = `0x${"42".repeat(32)}` as Hex;

/** MESSAGE as Circle's attestation service returns it: with its nonce. */
export const ATTESTED_MESSAGE = patchCctpMessage(MESSAGE, {
  nonce: CIRCLE_NONCE,
  finalityThresholdExecuted: 2000,
});

/** Whether the burn was received on Base: `usedNonces` of its nonce. */
type UsedNonce = bigint | (() => bigint);

export function claimTransports(usedNonce: UsedNonce) {
  const sourceReceipt = {
    transactionHash: BURN_HASH,
    status: "0x1",
    blockNumber: "0x1",
    logs: [
      {
        address: CCTP_MESSAGE_TRANSMITTER,
        topics: [MESSAGE_SENT_TOPIC],
        data: encodeAbiParameters([{ type: "bytes" }], [MESSAGE]),
        blockNumber: "0x1",
        transactionHash: BURN_HASH,
        logIndex: "0x0",
      },
    ],
  };

  const stub = (chainId: number) =>
    custom({
      async request({ method, params }: { method: string; params?: any[] }) {
        switch (method) {
          case "eth_chainId":
            return toHex(chainId);
          case "eth_blockNumber":
            return "0x10";
          case "eth_getBlockByNumber":
            return {
              number: "0x10",
              hash: `0x${"ab".repeat(32)}`,
              timestamp: "0x65000000",
            };
          case "eth_getTransactionReceipt":
            return chainId === mainnet.id && params?.[0] === BURN_HASH
              ? sourceReceipt
              : null;
          case "eth_call": {
            // MessageTransmitter.usedNonces(bytes32): the zero nonce is
            // marked used on every chain, as on the real transmitters.
            const data = String(params?.[0]?.data ?? "");
            if (data.startsWith("0x95d89b41"))
              return encodeAbiParameters([{ type: "string" }], ["USDC"]);
            if (data.startsWith("0x313ce567")) return toHex(6n, { size: 32 });
            // Nothing is allowed yet.
            if (data.startsWith("0xdd62ed3e")) return toHex(0n, { size: 32 });
            const nonce = `0x${String(params?.[0]?.data ?? "").slice(10)}`;
            return /^0x0*$/.test(nonce)
              ? toHex(1n, { size: 32 })
              : toHex(
                  typeof usedNonce === "function" ? usedNonce() : usedNonce,
                  { size: 32 },
                );
          }
          default:
            return null;
        }
      },
    });

  return {
    ...getTransports(),
    [mainnet.id]: stub(mainnet.id),
    [base.id]: stub(base.id),
  };
}

/** Interpreter on `chainId` whose mainnet/Base transports serve the burn. */
export function createCctpRunner(
  chainId: number,
  usedNonce: UsedNonce = 0n,
  onBox?: (snapshot: Entry) => void,
) {
  const evm = new Interpreter(evml.registry, {
    account: ACCOUNT,
    transports: claimTransports(usedNonce),
    onEntry: onBox && boxListener(onBox),
  });
  evm.switchChainId(chainId);
  return evm;
}
