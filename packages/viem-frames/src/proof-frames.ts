import { shake256 } from "@noble/hashes/sha3";
import {
  type Address,
  bytesToHex,
  concatHex,
  fromRlp,
  type Hex,
  hexToBytes,
  keccak256,
  numberToHex,
  size,
  sliceHex,
  toRlp,
} from "viem";
import { proofFrameCandidate } from "./proof-profile";

// ethereum/EIPs c1f411a6. Mode 3 has different semantics on legacy devnets.
/** An operation with this flag reverts together with the next one. */
export const ATOMIC_BATCH_FLAG = 0x04;
const ELIDED = 0x40;
const EXPIRY = "0x81413f0cf12e9b6a49b1d0439e081c577d57ffff";
const PROTOCOL_VERIFIERS = new Set<string>(
  Object.values(proofFrameCandidate.provisionalVerifiers),
);
const GAS_CAP = 16_777_216n;
const U64 = 1n << 64n;
const U256 = 1n << 256n;

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(`Invalid proof frame transaction: ${reason}`);
}

function only(obj: object, fields: string[]) {
  for (const name of Object.keys(obj))
    check(fields.includes(name), `unexpected field ${name}`);
}

function unsigned(value: bigint, limit = U256) {
  check(
    typeof value === "bigint" && value >= 0n && value < limit,
    "integer out of bounds",
  );
}

type Fields = {
  flags: number;
  target: Address | null;
  limits: { execution: bigint; state: bigint };
  valueWei: bigint;
};
type Call = Fields & { mode: 0 | 1 | 2; data: Hex };
type Claim = Fields & { mode: 3; key: Hex; message: Hex };

type Envelope<F> = {
  chainId: bigint;
  nonceKeys: readonly [];
  nonce: bigint;
  sender: Address;
  frames: readonly F[];
  fees: { maxFeeWei: bigint; maxPriorityFeePerGasWei: bigint };
  blobVersionedHashes: readonly Hex[];
};

export type ProofFrameTransaction = Envelope<Call | (Claim & { proof: Hex })>;
/** A claim commits to the length in bytes before the prover runs. */
export type ProofFrameRequest = Envelope<
  Call | (Claim & { proofLength: number })
>;

type WireFrame = Fields & {
  mode: 0 | 1 | 2 | 3;
  data: Hex;
  proofLength?: number;
};
type Format = "candidate" | "devnet0";
type Wire = Envelope<WireFrame>;

function integer(n: bigint): Hex {
  if (n === 0n) return "0x";
  const hex = numberToHex(n);
  return hex.length % 2 ? `0x0${hex.slice(2)}` : hex;
}

function frameFields(f: WireFrame) {
  return [
    integer(BigInt(f.mode)),
    integer(BigInt(f.flags)),
    f.target ?? "0x",
    [integer(f.limits.execution), integer(f.limits.state)],
    integer(f.valueWei),
    f.data,
  ];
}

// Devnet 0 replaces proof data with a nested RLP pair only in the signing input.
export function encode(tx: Wire, elide?: readonly ProofInfo[]): Hex {
  return concatHex([
    "0x06",
    toRlp([
      integer(tx.chainId),
      tx.nonceKeys,
      integer(tx.nonce),
      tx.sender,
      tx.frames.map((f, i) => {
        const fields = frameFields(f);
        const info = elide?.[i];
        if (info) fields[5] = [info.claim, integer(BigInt(info.proofLength))];
        return fields;
      }),
      [integer(tx.fees.maxFeeWei), integer(tx.fees.maxPriorityFeePerGasWei)],
      tx.blobVersionedHashes,
    ]),
  ]);
}

function list(item: unknown, length?: number): unknown[] {
  if (!Array.isArray(item) || (length !== undefined && item.length !== length))
    throw new Error("Invalid RLP list");
  return item;
}

function bytes(item: unknown): Hex {
  if (
    typeof item !== "string" ||
    !/^0x[0-9a-fA-F]*$/.test(item) ||
    item.length % 2
  )
    throw new Error("Expected hex bytes");
  return item as Hex;
}

function uint(item: unknown) {
  const hex = bytes(item);
  return hex === "0x" ? 0n : BigInt(hex);
}

function decode(raw: Hex): Wire {
  if (!bytes(raw).startsWith("0x06")) throw new Error("Expected type 0x06");
  const [chainId, nonceKeys, nonce, sender, frames, fees, blobs] = list(
    fromRlp(sliceHex(raw, 1)),
    7,
  );
  list(nonceKeys, 0);
  const [max, priority] = list(fees, 2);
  const tx: Wire = {
    chainId: uint(chainId),
    nonceKeys: [],
    nonce: uint(nonce),
    sender: bytes(sender),
    frames: list(frames).map((item) => {
      const [mode, flags, target, limits, value, data] = list(item, 6);
      const [execution, state] = list(limits, 2);
      return {
        mode: Number(uint(mode)) as WireFrame["mode"],
        flags: Number(uint(flags)),
        target: target === "0x" ? null : bytes(target),
        limits: { execution: uint(execution), state: uint(state) },
        valueWei: uint(value),
        data: bytes(data),
      };
    }),
    fees: { maxFeeWei: uint(max), maxPriorityFeePerGasWei: uint(priority) },
    blobVersionedHashes: list(blobs).map(bytes),
  };
  if (encode(tx) !== raw.toLowerCase()) throw new Error("Noncanonical RLP");
  return tx;
}

export function wire(
  input: ProofFrameTransaction | ProofFrameRequest,
  request: boolean,
  format: Format = "candidate",
): Wire {
  // Read nested accessors once so validation, signing and encoding agree.
  const tx = structuredClone(input);
  only(tx, [
    "chainId",
    "nonceKeys",
    "nonce",
    "sender",
    "frames",
    "fees",
    "blobVersionedHashes",
  ]);
  only(tx.fees, ["maxFeeWei", "maxPriorityFeePerGasWei"]);
  return {
    ...tx,
    frames: tx.frames.map((f) => {
      const common = ["mode", "flags", "target", "limits", "valueWei"];
      only(f.limits, ["execution", "state"]);
      if (f.mode !== 3) {
        only(f, [...common, "data"]);
        return f;
      }
      only(f, [...common, "key", "message", request ? "proofLength" : "proof"]);
      check(f.flags === 0, "proof flags");
      const keyLength = size(bytes(f.key)),
        messageLength = size(bytes(f.message));
      if (format === "devnet0")
        check(
          keyLength === 32 && messageLength === 32,
          "Devnet 0 claim lengths",
        );
      const claim =
        format === "devnet0"
          ? concatHex([f.key, f.message])
          : concatHex([
              numberToHex(keyLength, { size: 1 }),
              numberToHex(messageLength, { size: 1 }),
              f.key,
              f.message,
            ]);
      if (request && "proofLength" in f) {
        check(
          Number.isInteger(f.proofLength) &&
            f.proofLength >= 0 &&
            f.proofLength < 2 ** 32,
          "proof length",
        );
        if (format === "devnet0") return { ...f, data: claim };
        return {
          ...f,
          flags: ELIDED,
          data: concatHex([claim, numberToHex(f.proofLength, { size: 4 })]),
        };
      }
      if (!request && "proof" in f)
        return { ...f, data: concatHex([claim, bytes(f.proof)]) };
      throw new Error("Expected proof bytes or committed proof length");
    }),
  };
}

function split(
  frame: WireFrame,
  sender: Address,
  allowElided: boolean,
  format: Format,
) {
  const { data, flags } = frame;
  if (format === "devnet0") {
    check(flags === 0, "proof flags");
    check(size(data) >= 64, "truncated Devnet 0 claim");
    const key = sliceHex(data, 0, 32);
    check(!/^0x0+$/.test(key), "all-zero key");
    return {
      key,
      message: sliceHex(data, 32, 64),
      claim: sliceHex(data, 0, 64),
      proofLength: frame.proofLength ?? size(data) - 64,
      verifier: frame.target ?? sender,
    };
  }
  const elided = flags === ELIDED;
  if (elided && !allowElided)
    throw new Error("Elided proof is invalid in a transaction");
  check(flags === 0 || elided, "proof flags");
  check(size(data) >= 2, "missing claim lengths");
  const k = Number(sliceHex(data, 0, 1)),
    m = Number(sliceHex(data, 1, 2));
  check(k >= 32 && k <= 64 && m >= 32 && m <= 64, "claim lengths");
  const keyEnd = 2 + k;
  const end = keyEnd + m;
  check(size(data) >= end, "truncated claim");
  const key = sliceHex(data, 2, keyEnd);
  check(!/^0x0+$/.test(key), "all-zero key");
  const message = sliceHex(data, keyEnd, end);
  const claim = sliceHex(data, 0, end);
  const suffix = size(data) - end;
  if (elided && suffix !== 4)
    throw new Error("Expected four elided length bytes");
  const proofLength = elided ? Number(sliceHex(data, end)) : suffix;
  return {
    key,
    message,
    claim,
    proofLength,
    verifier: frame.target ?? sender,
  };
}

type ProofInfo = ReturnType<typeof split>;

// Proof data (at least 66 bytes) and its enclosing list both use long RLP
// prefixes. Count the complete frame without materializing a proof placeholder.
function longRlpSize(length: number) {
  return 1 + size(integer(BigInt(length))) + length;
}

function proofFrameSize(f: WireFrame, proof: ProofInfo) {
  const fields = frameFields({ ...f, flags: 0 }).slice(0, -1);
  const header = fields.reduce<number>(
    (sum, item) => sum + size(toRlp(item)),
    0,
  );
  return longRlpSize(
    header + longRlpSize(size(proof.claim) + proof.proofLength),
  );
}

export function validate(
  tx: Wire,
  allowElided: boolean,
  format: Format = "candidate",
) {
  unsigned(tx.chainId);
  unsigned(tx.nonce, U64 - 1n);
  list(tx.nonceKeys, 0);
  check(size(bytes(tx.sender)) === 20, "sender address");
  unsigned(tx.fees.maxFeeWei);
  unsigned(tx.fees.maxPriorityFeePerGasWei);
  list(tx.blobVersionedHashes);
  check(tx.blobVersionedHashes.length <= 6, "blob count"); // EIP-7594
  for (const hash of tx.blobVersionedHashes)
    check(size(bytes(hash)) === 32 && hash.startsWith("0x01"), "blob hash");
  list(tx.frames);
  check(tx.frames.length > 0 && tx.frames.length <= 64, "frame count");

  const claims: ProofInfo[] = [];
  let expiry = false;
  let executionLimit = 0n;
  let stateLimit = 0n;
  let validationExecution = 0n;
  let validationState = 0n;
  let paymentAllowed = false;
  let valueCost = 0n;
  let dataCost = 0;
  let proofBytes = 0;
  let proofFloor = 0;
  const base = format === "devnet0" ? 12000 : 9000;
  let floor = base;
  for (const [i, f] of tx.frames.entries()) {
    const { mode, flags, target, valueWei, limits } = f;
    check([0, 1, 2, 3].includes(mode), "mode");
    check(target === null || size(bytes(target)) === 20, "target address");
    const self =
      target === null || target.toLowerCase() === tx.sender.toLowerCase();
    unsigned(valueWei);
    check(mode === 2 || valueWei === 0n, "only SENDER can transfer value");
    unsigned(limits.execution, U64);
    unsigned(limits.state, U64);
    executionLimit += limits.execution;
    stateLimit += limits.state;
    check(executionLimit + stateLimit < U64, "total gas");
    bytes(f.data);
    if (mode === 3) {
      check(i === claims.length, "proofs must lead");
      check(limits.state === 0n, "proof state gas");
      claims.push(split(f, tx.sender, allowElided, format));
    } else {
      check(Number.isInteger(flags) && flags >= 0 && flags <= 7, "flags");
      if (flags & 2) check(self, "execution approval target");
      if (flags & ATOMIC_BATCH_FLAG)
        check(
          mode !== 1 && i + 1 < tx.frames.length && tx.frames[i + 1].mode !== 1,
          "atomic batch boundary",
        );
      if (
        flags & ATOMIC_BATCH_FLAG ||
        (i > 0 && tx.frames[i - 1].flags & ATOMIC_BATCH_FLAG)
      )
        check((flags & 3) === 0, "batch approval");
      if (mode === 1 && target?.toLowerCase() === EXPIRY) {
        check(
          !expiry && flags === 0 && limits.state === 0n && size(f.data) === 8,
          "expiry verifier",
        );
        expiry = true;
      }
    }
    // Earliest possible payment prefix. A flag permits APPROVE, but
    // establishing actual approval requires running the account.
    if (!paymentAllowed) {
      validationExecution = executionLimit;
      validationState = stateLimit;
      paymentAllowed = (flags & 1) !== 0;
    }
    const proof = claims[i];
    const n = proof?.proofLength ?? 0;
    const length = proof
      ? proofFrameSize(f, proof)
      : size(toRlp(frameFields(f)));
    const protocol =
      proof && target && PROTOCOL_VERIFIERS.has(target.toLowerCase());
    const proofFloorCost = (format === "candidate" && protocol ? 48 : 64) * n;
    proofBytes += n;
    proofFloor += proofFloorCost;
    floor += 64 * (length - n) + proofFloorCost;
    check(floor <= Number(GAS_CAP), "calldata floor");
    if (valueWei > 0n && !self) valueCost += 6000n;
    for (const byte of hexToBytes(proof?.claim ?? f.data))
      dataCost += byte === 0 ? 4 : 16;
  }
  const proofCost = 16 * proofBytes;
  dataCost += proofCost;
  const intrinsic =
    BigInt(base + 475 * tx.frames.length + dataCost) + valueCost;
  check(intrinsic + executionLimit <= GAS_CAP, "execution gas cap");
  return {
    claims,
    gas: {
      intrinsic,
      floor: BigInt(floor),
      executionLimit,
      stateLimit,
      validationExecution,
      validationState,
      valueCost,
      dataCost: BigInt(dataCost),
      proofBytes: BigInt(proofBytes),
      proofCost: BigInt(proofCost),
      proofFloor: BigInt(proofFloor),
    },
  };
}

function signingInput(tx: Wire, allowElided: boolean) {
  const claims = validate(tx, allowElided).claims.map((c) => ({
    ...c,
    elidedData: concatHex([c.claim, numberToHex(c.proofLength, { size: 4 })]),
  }));
  const signingPreimage = encode({
    ...tx,
    frames: tx.frames.map((f, i) =>
      f.mode === 3 ? { ...f, flags: ELIDED, data: claims[i].elidedData } : f,
    ),
  });
  const wideSigHash = bytesToHex(
    shake256(hexToBytes(signingPreimage), { dkLen: 40 }),
  );
  const sigHash = sliceHex(wideSigHash, 0, 32);
  const proofs = claims.map((c) => {
    const length = size(c.message);
    const resolvedClaim =
      (length === 32 || length === 40) && /^0x0+$/.test(c.message)
        ? concatHex([
            sliceHex(c.claim, 0, 2 + size(c.key)),
            sliceHex(wideSigHash, 0, length),
          ])
        : c.claim;
    return { ...c, resolvedClaim };
  });
  return { signingPreimage, sigHash, wideSigHash, txHash: sigHash, proofs };
}

export function encodeProofFrameTransaction(
  transaction: ProofFrameTransaction,
) {
  const tx = wire(transaction, false);
  validate(tx, false);
  return encode(tx);
}

export function decodeProofFrameTransaction(raw: Hex): ProofFrameTransaction {
  return decodeTransaction(raw, "candidate");
}

export function decodeTransaction(
  raw: Hex,
  format: Format,
): ProofFrameTransaction {
  const tx = decode(raw);
  const { claims } = validate(tx, false, format);
  return {
    ...tx,
    frames: tx.frames.map((f, i) => {
      if (f.mode !== 3) return { ...f, mode: f.mode };
      const { data, ...fields } = f;
      const { key, message, claim } = claims[i];
      const proof =
        size(data) === size(claim) ? "0x" : sliceHex(data, size(claim));
      return { ...fields, mode: 3, key, message, proof };
    }),
  };
}

export function hashProofFrameTransaction(transaction: ProofFrameTransaction) {
  const tx = wire(transaction, false);
  const input = signingInput(tx, false);
  const rawTransaction = encode(tx);
  return { ...input, rawTransaction, payloadHash: keccak256(rawTransaction) };
}

export function proofFrameSigningInput(request: ProofFrameRequest) {
  return signingInput(wire(request, true), true);
}

/** Hash projection only. Partially or fully stripped bytes cannot be decoded as transactions. */
export function hashProofFrameInput(raw: Hex) {
  return signingInput(decode(raw), true);
}

function min(a: bigint, b: bigint) {
  return a < b ? a : b;
}

function max(a: bigint, b: bigint) {
  return a > b ? a : b;
}

/** Reserve at the including block's base fees, both in wei per unit of gas. */
export function proofFrameBudget(
  request: ProofFrameRequest,
  baseFee: bigint,
  blobBaseFee?: bigint,
) {
  return frameBudget("candidate", request, baseFee, blobBaseFee);
}

export function frameBudget(
  format: Format,
  request: ProofFrameRequest,
  baseFee: bigint,
  blobBaseFee?: bigint,
) {
  const tx = wire(request, true, format);
  const { gas } = validate(tx, true, format);
  unsigned(baseFee);
  if (blobBaseFee !== undefined) unsigned(blobBaseFee);
  const blobGas = BigInt(tx.blobVersionedHashes.length) * 131072n;
  check(blobGas === 0n || blobBaseFee !== undefined, "missing blob base fee");
  const blobFee = blobGas * (blobBaseFee ?? 0n);
  const standardGasLimit = gas.intrinsic + gas.executionLimit + gas.stateLimit;
  const maxGas = max(standardGasLimit, gas.floor + gas.stateLimit);
  const { maxFeeWei, maxPriorityFeePerGasWei } = tx.fees;
  const requiredMaxFee = maxGas * baseFee + blobFee;
  check(maxFeeWei >= requiredMaxFee, "fee budget below required maximum");
  const maxPriorityFee = min(
    maxPriorityFeePerGasWei * maxGas,
    maxFeeWei - requiredMaxFee,
  );
  const maxCost = requiredMaxFee + maxPriorityFee;
  const gasPrice = baseFee + maxPriorityFee / maxGas;

  // Each receipt supplies pre-refund execution and final, durable state.
  function settle(usage: readonly Fields["limits"][], refundCounter = 0n) {
    unsigned(refundCounter);
    list(usage, tx.frames.length);
    let frameExecution = 0n;
    let stateGas = 0n;
    for (const [i, { limits, mode }] of tx.frames.entries()) {
      const { execution, state } = usage[i];
      unsigned(execution, U64);
      unsigned(state, U64);
      check(
        execution <= limits.execution && state <= limits.state,
        `gas exceeds frame ${i} limits`,
      );
      check(
        mode !== 3 || execution === limits.execution,
        "proof execution gas",
      );
      frameExecution += execution;
      stateGas += state;
    }
    const gasUsedBeforeRefund = gas.intrinsic + frameExecution + stateGas;
    const unusedGas = standardGasLimit - gasUsedBeforeRefund;
    const appliedRefund = min(refundCounter, gasUsedBeforeRefund / 5n);
    const executionGas = max(
      gasUsedBeforeRefund - appliedRefund - stateGas,
      gas.floor,
    );
    const gasUsed = executionGas + stateGas;
    const baseFeePaid = gasUsed * baseFee + blobFee;
    const priorityFeePaid = min(
      maxPriorityFeePerGasWei * gasUsed,
      maxCost - baseFeePaid,
    );
    const fee = baseFeePaid + priorityFeePaid;
    return Object.freeze({
      unusedGas,
      gasUsedBeforeRefund,
      appliedRefund,
      executionGas,
      stateGas,
      gasUsed,
      baseFeePaid,
      priorityFeePaid,
      fee,
      payerRefund: maxCost - fee,
    });
  }

  return Object.freeze({
    ...gas,
    standardGasLimit,
    maxGas,
    blobGas,
    blobFee,
    requiredMaxFee,
    maxPriorityFee,
    maxCost,
    gasPrice,
    settle,
  });
}
