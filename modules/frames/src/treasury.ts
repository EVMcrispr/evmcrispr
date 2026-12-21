import type { TransactionAction } from "@evmcrispr/sdk";
import {
  type ProofFrameRequest,
  proofFrameCandidate,
  proofFrameSigningInput,
  reviewProofFrameTransaction,
  verifyProofFrameSignatures,
} from "@evmcrispr/viem-frames";
import {
  type Address,
  bytesToHex,
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  type Hex,
  keccak256,
  type PublicClient,
  padHex,
  parseAbi,
  parseAbiParameters,
  zeroAddress,
  zeroHash,
} from "viem";
import { address, fields, freeze, list } from "./policy-config";

// Local experiment. The pinned Devnet 0 host and the older leanSPHINCS
// candidate have different proof formats. Neither may send this request.
export interface TreasuryGrant {
  wallet: Address;
  executor: Address;
  treasury: Address;
  threshold: number;
  /** secp256k1 addresses or 40-byte leanSPHINCS public keys. */
  keys: readonly Hex[];
  maxTotalValue: bigint;
  maxFee: bigint;
}

export type RecipientGrant = Omit<TreasuryGrant, "treasury"> & {
  recipients: readonly Address[];
};

const reviews = new WeakSet<object>();
const abi = parseAbi([
  "function wallet() view returns (address)",
  "function policyId() view returns (bytes32)",
  "function revision() view returns (uint64)",
  "function remaining() view returns (uint128)",
  "function isModuleInstalled(uint256,address,bytes) view returns (bool)",
  "function installModule(uint256,address,bytes)",
  "function uninstallModule(uint256,address,bytes)",
  "function verify(bytes) returns (uint8)",
  "function execute(bytes32,bytes)",
  "function executeFromExecutor(bytes32,bytes) returns (bytes[])",
]);
const policyType = parseAbiParameters(
  "(uint8 version,uint8 threshold,bytes[] keys,address treasury,uint128 maxTotalValue,uint128 maxFee)",
);
const recipientPolicyType = parseAbiParameters(
  "(uint8 version,uint8 threshold,bytes[] keys,address[] recipients,uint128 maxTotalValue,uint128 maxFee)",
);
const batchMode = padHex("0x01", { dir: "right" });
const sentinel = padHex("0x01", { size: 20 });

function key(value: Hex): Hex {
  if (
    typeof value !== "string" ||
    !/^0x([\da-fA-F]{40}|[\da-fA-F]{80})$/.test(value) ||
    BigInt(value) === 0n
  )
    throw Error("Invalid treasury key");
  return value.toLowerCase() as Hex;
}

function grantRecipients(grant: TreasuryGrant | RecipientGrant) {
  if ("treasury" in grant) return [address(grant.treasury)];
  return list(grant.recipients, 1, 3)
    .map(address)
    .sort((a, b) => Number(BigInt(a) - BigInt(b)));
}

function encodeGrant(grant: TreasuryGrant | RecipientGrant) {
  const multiple = "recipients" in grant;
  fields(grant, [
    "wallet",
    "executor",
    multiple ? "recipients" : "treasury",
    "threshold",
    "keys",
    "maxTotalValue",
    "maxFee",
  ]);
  const { threshold, maxFee, maxTotalValue } = grant;
  const wallet = address(grant.wallet),
    executor = address(grant.executor);
  const recipients = grantRecipients(grant);
  const keys = list(grant.keys, 1, 3).map(key);
  if (
    new Set([wallet, executor, ...recipients]).size !== 2 + recipients.length ||
    new Set(keys).size !== keys.length ||
    !Number.isInteger(threshold) ||
    threshold < 1 ||
    threshold > keys.length
  )
    throw Error("Invalid treasury grant");
  for (const cap of [maxFee, maxTotalValue])
    if (typeof cap !== "bigint" || cap <= 0n || cap >= 1n << 128n)
      throw Error("Invalid treasury cap");
  if (threshold - keys.filter((k) => k.length === 42).length > 1)
    throw Error("Insufficient validation budget");
  const common = { threshold, keys, maxFee, maxTotalValue };
  const data = multiple
    ? encodeAbiParameters(recipientPolicyType, [
        { version: 2, ...common, recipients },
      ])
    : encodeAbiParameters(policyType, [
        { version: 1, ...common, treasury: recipients[0] },
      ]);
  return {
    wallet,
    executor,
    recipients,
    keys,
    data,
    policyId: keccak256(data),
  };
}

/** Submit through the existing wallet's normal authority. Removal from
 * a linked list needs the current predecessor, including the head sentinel. */
export function treasuryModuleAction(
  wallet: Address,
  executor: Address,
  kind: "kernel" | "nexus" | "safe7579",
  change:
    | { install: TreasuryGrant | RecipientGrant }
    | { remove: true; previous?: Address },
): TransactionAction {
  const to = address(wallet),
    module = address(executor);
  if (!["kernel", "nexus", "safe7579"].includes(kind) || to === module)
    throw Error("Invalid executor binding");
  const install = "install" in change;
  fields(change, install ? ["install"] : ["remove", "previous"]);
  if (!install && change.remove !== true)
    throw Error("Expected explicit executor removal");
  let init: Hex = "0x";
  if (install) {
    const grant = encodeGrant(change.install);
    if (grant.wallet !== to || grant.executor !== module)
      throw Error("Grant binding mismatch");
    init =
      kind === "kernel"
        ? encodePacked(
            ["address", "bytes"],
            [
              zeroAddress,
              encodeAbiParameters(parseAbiParameters("bytes,bytes"), [
                grant.data,
                "0x",
              ]),
            ],
          )
        : grant.data;
  } else if (kind !== "kernel") {
    init = encodeAbiParameters(parseAbiParameters("address,bytes"), [
      address(change.previous ?? sentinel),
      "0x",
    ]);
  }
  return {
    to,
    data: encodeFunctionData({
      abi,
      functionName: install ? "installModule" : "uninstallModule",
      args: [2n, module, init],
    }),
  };
}

export interface TreasuryIntent {
  revision: bigint;
  remaining: bigint;
  nonce: bigint;
  fees: ProofFrameRequest["fees"];
  signers: readonly Hex[];
  /** Raw EVML output, narrowed to native transfers during review. */
  actions: readonly unknown[];
}

/** Offline review on the local chain. The caller supplies the latest grant
 * state and native executor nonce. Never infer authority from a wallet type. */
export function reviewTreasuryBatch(
  grant: TreasuryGrant,
  intent: TreasuryIntent,
): TreasuryReview;
export function reviewTreasuryBatch(
  grant: RecipientGrant,
  intent: TreasuryIntent,
): RecipientReview;
export function reviewTreasuryBatch(
  grant: TreasuryGrant | RecipientGrant,
  intent: TreasuryIntent,
): TreasuryReview | RecipientReview;
export function reviewTreasuryBatch(
  grant: TreasuryGrant | RecipientGrant,
  intent: TreasuryIntent,
) {
  return reviewBatch(grant, intent);
}

function reviewBatch(
  grant: TreasuryGrant | RecipientGrant,
  intent: TreasuryIntent,
) {
  const { wallet, executor, recipients, keys, policyId } = encodeGrant(grant);
  fields(intent, [
    "revision",
    "remaining",
    "nonce",
    "fees",
    "signers",
    "actions",
  ]);
  fields(intent.fees, ["maxFeeWei", "maxPriorityFeePerGasWei"]);
  const { revision, remaining, nonce, fees } = intent;
  if (
    typeof revision !== "bigint" ||
    revision < 1n ||
    revision >= 1n << 64n ||
    typeof remaining !== "bigint" ||
    remaining > grant.maxTotalValue ||
    fees.maxFeeWei <= 0n ||
    fees.maxFeeWei > grant.maxFee ||
    fees.maxPriorityFeePerGasWei >= 1n << 128n
  )
    throw Error("Invalid grant state or fees");
  const signers = list(intent.signers, grant.threshold, grant.threshold).map(
    key,
  );
  if (
    new Set(signers).size !== grant.threshold ||
    signers.some((k) => !keys.includes(k))
  )
    throw Error("Expected distinct authorized signers");
  const calls = list(intent.actions, 1, 8).map((action) => {
    fields(action, ["to", "from", "chainId", "value", "data", "operation"]);
    const target = address(action.to);
    if (
      !recipients.includes(target) ||
      ("from" in action && address(action.from) !== wallet) ||
      ("chainId" in action && action.chainId !== 31337) ||
      ("operation" in action && action.operation !== 0) ||
      ("data" in action && action.data !== "0x") ||
      typeof action.value !== "bigint" ||
      action.value <= 0n
    )
      throw Error(
        "Expected a native wallet transfer to an authorized recipient",
      );
    return { target, value: action.value, callData: "0x" as const };
  });
  const total = calls.reduce((sum, c) => sum + c.value, 0n);
  if (total > remaining) throw Error("Treasury budget exceeded");
  const amounts = calls.map((c) => c.value);
  const verification =
    "recipients" in grant
      ? encodeAbiParameters(
          parseAbiParameters("bytes32,uint64,bytes,uint256[]"),
          [
            policyId,
            revision,
            bytesToHex(
              Uint8Array.from(calls, (c) => recipients.indexOf(c.target)),
            ),
            amounts,
          ],
        )
      : encodeAbiParameters(parseAbiParameters("bytes32,uint64,uint256[]"), [
          policyId,
          revision,
          amounts,
        ]);
  const batch = encodeAbiParameters(
    parseAbiParameters("(address target,uint256 value,bytes callData)[]"),
    [calls],
  );
  const inner = encodeFunctionData({
    abi,
    functionName: "executeFromExecutor",
    args: [batchMode, batch],
  });
  const outer = encodePacked(
    ["address", "uint256", "bytes"],
    [wallet, 0n, inner],
  );
  const proofs = signers.map((k) => {
    const pq = k.length === 82;
    const verifiers = proofFrameCandidate.provisionalVerifiers;
    return {
      mode: 3 as const,
      flags: 0,
      target: pq ? verifiers.leanSPHINCS : verifiers.secp256k1,
      key: pq ? k : padHex(k),
      message: pq ? padHex("0x", { size: 40 }) : zeroHash,
      proofLength: pq ? 6772 : 65,
      valueWei: 0n,
      limits: { execution: pq ? 23600n : 3100n, state: 0n },
    };
  });
  const verifyGas =
    100000n - proofs.reduce((n, f) => n + f.limits.execution, 0n);
  if (verifyGas < 70000n) throw Error("Insufficient validation budget");
  const request: ProofFrameRequest = {
    chainId: 31337n,
    nonceKeys: [],
    nonce,
    sender: executor,
    fees: { ...fees },
    blobVersionedHashes: [],
    frames: [
      ...proofs,
      {
        mode: 1,
        flags: 3,
        target: executor,
        valueWei: 0n,
        limits: { execution: verifyGas, state: 0n },
        data: encodeFunctionData({
          abi,
          functionName: "verify",
          args: [verification],
        }),
      },
      {
        mode: 2,
        flags: 0,
        target: executor,
        valueWei: 0n,
        limits: { execution: 1000000n, state: 500000n },
        data: encodeFunctionData({
          abi,
          functionName: "execute",
          args: [zeroHash, outer],
        }),
      },
    ],
  };
  const review = freeze({
    wallet,
    executor,
    ...("recipients" in grant ? { recipients } : { treasury: recipients[0] }),
    maxFee: grant.maxFee,
    policyId,
    revision,
    remaining,
    total,
    calls,
    request,
    ...proofFrameSigningInput(request),
  });
  reviews.add(review);
  return review;
}

export type TreasuryReview = Extract<
  ReturnType<typeof reviewBatch>,
  { treasury: Address }
>;
export type RecipientReview = Extract<
  ReturnType<typeof reviewBatch>,
  { recipients: readonly Address[] }
>;

/** Verify local secp256k1 proofs and return bytes without broadcasting.
 * The older candidate PQ signer cannot verify the draft's 40-byte message. */
export async function finalizeTreasuryBatch(
  review: TreasuryReview | RecipientReview,
  signatures: readonly Hex[],
) {
  if (!reviews.has(review)) throw Error("Expected original treasury review");
  if (review.proofs.some((p) => p.proofLength !== 65))
    throw Error("Draft leanSPHINCS is review only");
  list(signatures, review.proofs.length, review.proofs.length);
  const { rawTransaction, txHash } = await verifyProofFrameSignatures(
    reviewProofFrameTransaction(review.request),
    signatures,
  );
  return { rawTransaction, txHash };
}

/** Recheck both sides at a single local block before collecting signatures.
 * The runtime hash must come from an independently trusted deployment. */
export async function checkTreasuryBatch(
  client: PublicClient,
  runtimeHash: Hex,
  review: TreasuryReview | RecipientReview,
) {
  if (!reviews.has(review)) throw Error("Expected original treasury review");
  const { executor, wallet, policyId, revision, remaining, request } = review;
  if ((await client.getChainId()) !== 31337)
    throw Error("Expected local chain 31337");
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const contract = { address: executor, abi, blockNumber };
  const [
    code,
    bound,
    installed,
    id,
    rev,
    left,
    nonce,
    feeBalance,
    walletBalance,
  ] = await Promise.all([
    client.getCode({ address: executor, blockNumber }),
    client.readContract({ ...contract, functionName: "wallet" }),
    client.readContract({
      address: wallet,
      abi,
      blockNumber,
      functionName: "isModuleInstalled",
      args: [2n, executor, "0x"],
    }),
    client.readContract({ ...contract, functionName: "policyId" }),
    client.readContract({ ...contract, functionName: "revision" }),
    client.readContract({ ...contract, functionName: "remaining" }),
    client.getTransactionCount({ address: executor, blockNumber }),
    client.getBalance({ address: executor, blockNumber }),
    client.getBalance({ address: wallet, blockNumber }),
  ]);
  if (
    !code ||
    keccak256(code) !== runtimeHash ||
    bound !== wallet ||
    !installed ||
    policyId !== id ||
    rev !== revision ||
    left !== remaining
  )
    throw Error("Missing or stale treasury grant");
  if (
    !Number.isSafeInteger(nonce) ||
    BigInt(nonce) !== request.nonce ||
    feeBalance < request.fees.maxFeeWei
  )
    throw Error("Stale executor nonce or insufficient fee balance");
  if (walletBalance < review.total)
    throw Error("Insufficient wallet balance for treasury batch");
}
