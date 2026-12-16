import type { Address, Hex } from "viem";
import {
  bytesToHex,
  decodeEventLog,
  getAddress,
  hexToBigInt,
  hexToBytes,
  parseAbi,
} from "viem";

/**
 * CCIP 2.0's `CCIPMessageSent`, and the message it carries in the
 * `MessageV1` wire format of Chainlink's `MessageV1Codec` (OnRamp 2.0.0):
 * fixed fields, then length-prefixed ones, with destination addresses as
 * raw bytes (20 for an EVM chain) and source addresses abi-encoded.
 */
export const ccipMessageSentAbi = parseAbi([
  "struct Receipt { address issuer; uint32 destGasLimit; uint32 destBytesOverhead; uint256 feeTokenAmount; bytes extraArgs; }",
  "event CCIPMessageSent(uint64 indexed destChainSelector, address indexed sender, bytes32 indexed messageId, address feeToken, uint256 tokenAmountBeforeTokenPoolFees, bytes encodedMessage, Receipt[] receipts, bytes[] verifierBlobs)",
]);

export interface CcipTokenTransferV1 {
  amount: bigint;
  /** The token on the destination chain. */
  destToken: Address;
  /** Who receives it there. */
  tokenReceiver: Address;
}

export interface CcipMessageV1 {
  sourceChainSelector: bigint;
  destChainSelector: bigint;
  messageNumber: bigint;
  receiver: Hex;
  tokenTransfer?: CcipTokenTransferV1;
  data: Hex;
}

/** A reader over the encoded bytes that refuses to read past their end. */
function reader(bytes: Uint8Array) {
  let offset = 0;
  const take = (length: number): Uint8Array => {
    if (offset + length > bytes.length) {
      throw new Error(
        `CCIP message ends at byte ${bytes.length}, ${length} more wanted at ${offset}`,
      );
    }
    const out = bytes.subarray(offset, offset + length);
    offset += length;
    return out;
  };
  const uint = (length: number) => hexToBigInt(bytesToHex(take(length)));
  return {
    take,
    uint,
    /** A field prefixed by its length on `width` bytes. */
    field: (width: 1 | 2) => take(Number(uint(width))),
    get offset() {
      return offset;
    },
  };
}

/** An EVM address written as its 20 raw bytes. */
function rawAddress(bytes: Uint8Array): Address {
  if (bytes.length !== 20) {
    throw new Error(`expected a 20-byte address, got ${bytes.length} bytes`);
  }
  return getAddress(bytesToHex(bytes));
}

export function decodeCcipMessageV1(encoded: Hex): CcipMessageV1 {
  const r = reader(hexToBytes(encoded));
  const version = Number(r.uint(1));
  if (version !== 1) throw new Error(`unknown CCIP message version ${version}`);
  const sourceChainSelector = r.uint(8);
  const destChainSelector = r.uint(8);
  const messageNumber = r.uint(8);
  r.take(4 + 4 + 4 + 32); // gas limits, finality, CCV and executor hash
  r.field(1); // onRamp
  r.field(1); // offRamp
  r.field(1); // sender
  const receiver = bytesToHex(r.field(1));
  r.field(2); // destBlob
  const transferLength = Number(r.uint(2));
  let tokenTransfer: CcipTokenTransferV1 | undefined;
  if (transferLength > 0) {
    const start = r.offset;
    const transferVersion = Number(r.uint(1));
    if (transferVersion !== 1) {
      throw new Error(`unknown CCIP token transfer version ${transferVersion}`);
    }
    const amount = r.uint(32);
    r.field(1); // source pool
    r.field(1); // source token
    const destToken = rawAddress(r.field(1));
    const tokenReceiver = rawAddress(r.field(1));
    r.field(2); // pool extra data
    if (r.offset - start !== transferLength) {
      throw new Error("CCIP token transfer length does not match its fields");
    }
    tokenTransfer = { amount, destToken, tokenReceiver };
  }
  const data = bytesToHex(r.field(2));
  return {
    sourceChainSelector,
    destChainSelector,
    messageNumber,
    receiver,
    tokenTransfer,
    data,
  };
}

/** The message a 2.0 OnRamp's `CCIPMessageSent` log carries. */
export function decodeCcipMessageSent(log: {
  topics: readonly Hex[];
  data: Hex;
}): { messageId: Hex; message: CcipMessageV1 } {
  const { args } = decodeEventLog({
    abi: ccipMessageSentAbi,
    data: log.data,
    topics: log.topics as [Hex, ...Hex[]],
  });
  return {
    messageId: args.messageId,
    message: decodeCcipMessageV1(args.encodedMessage),
  };
}
