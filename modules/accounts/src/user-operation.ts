import type { TransactionAction } from "@evmcrispr/sdk";
import type { SmartBatchPlan } from "@evmcrispr/sdk/onchain";
import {
  checkSmartAccountReceipt,
  encodeErc7579Execution,
  prepareSmartAccountTransaction,
} from "@evmcrispr/sdk/onchain/compiler";
import {
  type Address,
  type BundlerRpcSchema,
  concatHex,
  decodeAbiParameters,
  encodeAbiParameters,
  getAddress,
  type Hex,
  isAddressEqual,
  isHash,
  keccak256,
  type PublicClient,
  parseAbiParameters,
  stringToHex,
  TransactionReceiptNotFoundError,
  type WalletClient,
} from "viem";
import {
  entryPoint07Abi,
  formatUserOperationRequest,
  getUserOperationHash,
} from "viem/account-abstraction";
import { authorization, validity } from "./authorization";
import { type VerifiedAccount, verifyAccount } from "./inspect";

export interface UserOperationRequest {
  chainId: number;
  account: Address;
  validator?: Address;
  calls: readonly TransactionAction[];
  /** Required if the threshold leaves a choice of owners. */
  signers?: readonly Address[];
  /** Reuse the same terms for independent signers. Imports require a local ceiling. */
  quote?: Hex;
  maxFeeWei?: bigint;
}

type BundlerMethod<M extends BundlerRpcSchema[number]["Method"]> = Extract<
  BundlerRpcSchema[number],
  { Method: M }
>;
// viem errors may include a URL or the complete signed request. Neither
// belongs in script logs, action results or worker errors.
function bundlerFailure(method: string): never {
  throw Error(`Bundler request failed for ${method}`);
}

async function checkBundler(bundler: PublicClient, profile: VerifiedAccount) {
  if (
    (await bundler.getChainId().catch(() => bundlerFailure("eth_chainId"))) !==
    profile.chainId
  )
    throw Error("Wrong bundler chain");
  const points = await bundler
    .request<BundlerMethod<"eth_supportedEntryPoints">>({
      method: "eth_supportedEntryPoints",
    })
    .catch(() => bundlerFailure("eth_supportedEntryPoints"));
  if (!points.some((point) => isAddressEqual(point, profile.entryPoint)))
    throw Error("Bundler does not support this EntryPoint");
}

function select(profile: VerifiedAccount, requested?: readonly Address[]) {
  const signers = (requested ?? profile.signers).map((s) => getAddress(s));
  if (
    signers.length !== profile.threshold ||
    new Set(signers).size !== signers.length ||
    signers.some(
      (s) => !profile.signers.some((owner) => isAddressEqual(s, owner)),
    )
  )
    throw Error(
      `Select exactly ${profile.threshold} distinct authorized signers`,
    );
  return signers.sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
}

async function currentNonce(rpc: PublicClient, profile: VerifiedAccount) {
  // Safe7579 selects its module from the high 160 bits of the full nonce.
  // Kernel root, Nexus default and Safe native owners all use key zero.
  const key =
    profile.authority === "safe-k1" ? BigInt(profile.validator!) << 32n : 0n;
  const nonce = await rpc.readContract({
    address: profile.entryPoint,
    abi: entryPoint07Abi,
    functionName: "getNonce",
    args: [profile.address, key],
  });
  if (nonce >> 64n !== key) throw Error("Unexpected EntryPoint nonce key");
  return nonce;
}

function stub(profile: VerifiedAccount): Hex {
  // ZeroDev ECDSA plugin stub. Kernel requires successful ecrecover even for estimation.
  const signature: Hex =
    "0xfffffffffffffffffffffffffffffff0000000000000000000000000000000007aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1c";
  return profile.authority === "safe-owners"
    ? concatHex([validity, ...Array<Hex>(profile.threshold).fill(signature)])
    : signature;
}

function quantity(value: Hex) {
  if (!/^0x[0-9a-f]{1,30}$/i.test(value))
    throw Error("Invalid bundler gas estimate");
  return BigInt(value);
}

async function estimate(
  rpc: PublicClient,
  bundler: PublicClient,
  profile: VerifiedAccount,
  nonce: bigint,
  callData: Hex,
) {
  const { maxFeePerGas, maxPriorityFeePerGas } = await rpc.estimateFeesPerGas({
    type: "eip1559",
    chain: rpc.chain,
  });
  const request = formatUserOperationRequest({
    sender: profile.address,
    nonce,
    callData,
    maxFeePerGas,
    maxPriorityFeePerGas,
    signature: stub(profile),
  });
  const gas = await bundler
    .request<BundlerMethod<"eth_estimateUserOperationGas">>({
      method: "eth_estimateUserOperationGas",
      params: [request, profile.entryPoint],
    })
    .catch(() => bundlerFailure("eth_estimateUserOperationGas"));
  return [
    quantity(gas.verificationGasLimit),
    quantity(gas.callGasLimit),
    quantity(gas.preVerificationGas),
    maxFeePerGas,
    maxPriorityFeePerGas,
  ] as const;
}

const quoteAbi = parseAbiParameters("uint120[5], bytes32");
type Terms = Awaited<ReturnType<typeof estimate>>;
function build(
  profile: VerifiedAccount,
  signers: Address[],
  nonce: bigint,
  callData: Hex,
  terms: Terms,
) {
  const [
    verificationGasLimit,
    callGasLimit,
    preVerificationGas,
    maxFeePerGas,
    maxPriorityFeePerGas,
  ] = terms;
  // v0.7 enforces uint120 even on its uint128 packed gas fields.
  if (
    terms.some((n, i) => n < (i === 4 ? 0n : 1n) || n >= 1n << 120n) ||
    maxPriorityFeePerGas > maxFeePerGas
  )
    throw Error("Invalid UserOperation gas or fee");
  const operation = {
    sender: profile.address,
    nonce,
    callData,
    verificationGasLimit,
    callGasLimit,
    preVerificationGas,
    maxFeePerGas,
    maxPriorityFeePerGas,
    signature: "0x" as Hex,
  };
  const userOpHash = getUserOperationHash({
    chainId: profile.chainId,
    entryPointAddress: profile.entryPoint,
    entryPointVersion: "0.7",
    userOperation: operation,
  });
  const maxFeeWei =
    (verificationGasLimit + callGasLimit + preVerificationGas) * maxFeePerGas;
  // A quote is a consistency check, never an authorization. The EntryPoint
  // hash alone does not include the signer set or the current implementation.
  const binding = keccak256(
    stringToHex(JSON.stringify([userOpHash, profile, signers])),
  );
  const quote = encodeAbiParameters(quoteAbi, [terms, binding]);
  return {
    profile,
    signers,
    operation,
    userOpHash,
    maxFeeWei,
    payer: profile.address,
    quote,
  };
}
export type PreparedUserOperation = ReturnType<typeof build>;

export function execution({ calls, account, chainId }: UserOperationRequest) {
  for (const call of calls) {
    if (
      (call.chainId !== undefined && call.chainId !== chainId) ||
      (call.from && !isAddressEqual(call.from, account)) ||
      call.rpcUrl ||
      call.crossChain ||
      call.receiptCheck ||
      call.nonce !== undefined ||
      call.gas !== undefined ||
      call.fallbackGas !== undefined ||
      call.maxFeePerGas !== undefined ||
      call.maxPriorityFeePerGas !== undefined
    )
      throw Error("Unsupported UserOperation call context");
  }
  return encodeErc7579Execution(calls);
}

/** No wallet access. The host supplies both transports, never the script. */
export async function prepareUserOperation(
  rpc: PublicClient,
  request: UserOperationRequest,
  bundler: PublicClient = rpc,
) {
  const callData = execution(request);
  const { chainId, account, validator, quote, maxFeeWei } = request;
  const selected = request.signers?.slice();
  const profile = await verifyAccount(
    rpc,
    chainId,
    getAddress(account),
    validator,
  );
  const signers = select(profile, selected);
  await checkBundler(bundler, profile);
  const nonce = await currentNonce(rpc, profile);
  const terms =
    quote === undefined
      ? await estimate(rpc, bundler, profile, nonce, callData)
      : decodeAbiParameters(quoteAbi, quote)[0];
  const prepared = build(profile, signers, nonce, callData, terms);
  checkTerms(prepared, quote, maxFeeWei);
  return prepared;
}

function checkTerms(
  prepared: PreparedUserOperation,
  quote?: Hex,
  maxFeeWei?: bigint,
) {
  if (
    quote !== undefined &&
    (maxFeeWei === undefined || quote.toLowerCase() !== prepared.quote)
  )
    throw Error("Quote mismatch or missing local fee ceiling");
  if (maxFeeWei !== undefined && prepared.maxFeeWei > maxFeeWei)
    throw Error("UserOperation exceeds the fee ceiling");
}

/** Execution only. No account validation, gas settlement, or bundler admission. */
export async function previewExecution(
  rpc: PublicClient,
  request: UserOperationRequest,
) {
  const data = execution(request);
  const { address: to, entryPoint: from } = await verifyAccount(
    rpc,
    request.chainId,
    request.account,
    request.validator,
  );
  // Direct eth_call cannot follow a target-supplied CCIP Read URL.
  return rpc.request({
    method: "eth_call",
    params: [{ to, from, data }, "latest"],
  });
}

// Rebuild the unsigned operation from its quoted terms and reviewed calldata.
// Never forward extra fields from a worker, wallet or serialized quote.
function rebuild(review: PreparedUserOperation, profile: VerifiedAccount) {
  const { operation, signers, quote } = review;
  const fresh = build(
    profile,
    select(profile, signers),
    operation.nonce,
    operation.callData,
    decodeAbiParameters(quoteAbi, quote)[0],
  );
  const keys = Object.keys(fresh.operation) as (keyof typeof operation)[];
  if (
    keys.length !== Object.keys(operation).length ||
    keys.some((k) => operation[k] !== fresh.operation[k]) ||
    review.userOpHash !== fresh.userOpHash ||
    review.maxFeeWei !== fresh.maxFeeWei ||
    review.payer !== fresh.payer ||
    quote !== fresh.quote ||
    JSON.stringify(signers) !== JSON.stringify(fresh.signers) ||
    JSON.stringify(review.profile) !== JSON.stringify(profile)
  )
    throw Error("UserOperation changed after review");
  return fresh;
}

/** Check the action's original calls and user-selected route against the
 * prepared operation. Signing and submission also re-read the chain. */
export function assertReviewed(
  review: PreparedUserOperation,
  request?: UserOperationRequest,
) {
  const { profile, operation, signers } = rebuild(review, review.profile);
  if (!request) return;
  const validator = request.validator ?? null;
  if (
    request.chainId !== profile.chainId ||
    !isAddressEqual(request.account, profile.address) ||
    (validator !== null &&
      (!profile.validator || !isAddressEqual(validator, profile.validator))) ||
    (validator === null && profile.authority === "safe-k1") ||
    execution(request) !== operation.callData ||
    JSON.stringify(select(profile, request.signers)) !== JSON.stringify(signers)
  )
    throw Error("Request does not match the reviewed UserOperation");
  checkTerms(review, request.quote, request.maxFeeWei);
}

async function recheck(rpc: PublicClient, review: PreparedUserOperation) {
  const snapshot = structuredClone(review);
  const { address, chainId, validator } = snapshot.profile;
  const profile = await verifyAccount(
    rpc,
    chainId,
    address,
    validator ?? undefined,
  );
  if ((await currentNonce(rpc, profile)) !== snapshot.operation.nonce)
    throw Error("Stale UserOperation nonce");
  return rebuild(snapshot, profile);
}

/** One connected signer only. Never submits, including at the threshold. */
export async function signUserOperation(
  rpc: PublicClient,
  prepared: PreparedUserOperation,
  wallet: WalletClient,
  signer: Address,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const reviewed = await recheck(rpc, prepared);
  return (await authorization(rpc, reviewed)).sign(wallet, signer, signal);
}

export async function sendUserOperation(
  rpc: PublicClient,
  prepared: PreparedUserOperation,
  signatures: readonly Hex[],
  bundler: PublicClient = rpc,
  signal?: AbortSignal,
  plans: readonly SmartBatchPlan[] = [],
) {
  signal?.throwIfAborted();
  const parts = signatures.slice();
  const reviewed = await recheck(rpc, prepared);
  await checkBundler(bundler, reviewed.profile);
  const signature = await (await authorization(rpc, reviewed)).assemble(parts);
  const operation = formatUserOperationRequest({
    ...reviewed.operation,
    signature,
  });
  // The executor or its dependencies may have changed during the wallet prompt.
  for (const plan of plans) await prepareSmartAccountTransaction(rpc, plan);
  signal?.throwIfAborted();
  const hash = await bundler
    .request<BundlerMethod<"eth_sendUserOperation">>(
      {
        method: "eth_sendUserOperation",
        params: [operation, reviewed.profile.entryPoint],
      },
      { retryCount: 0 },
    )
    .catch(() => undefined);
  if (!hash || !isHash(hash))
    throw Error(
      `Bundler submission status unknown. Check ${reviewed.userOpHash} before retrying`,
    );
  if (hash.toLowerCase() !== reviewed.userOpHash)
    throw Error(
      `Bundler returned a different hash. Check ${reviewed.userOpHash} before retrying`,
    );
  return reviewed.userOpHash;
}

/** The bundler can locate the transaction. Only the chain can establish
 * whether the operation inside it succeeded. */
export async function waitForUserOperation(
  rpc: PublicClient,
  prepared: PreparedUserOperation,
  bundler: PublicClient = rpc,
  { signal, timeout = 120000 }: { signal?: AbortSignal; timeout?: number } = {},
) {
  const {
    profile: { entryPoint, address, chainId },
    userOpHash,
  } = prepared;
  assertReviewed(prepared);
  const end = Date.now() + timeout;
  const expired = () =>
    Error(`Timed out waiting for UserOperation ${userOpHash}`);
  // The host transport may not support cancellation. Bound each read and
  // discard late responses without starting another request after cancellation.
  async function bounded<T>(start: () => Promise<T>): Promise<T> {
    signal?.throwIfAborted();
    const remaining = end - Date.now();
    if (remaining <= 0) throw expired();
    let timer: ReturnType<typeof setTimeout>;
    let abort: () => void;
    const stopped = new Promise<never>((_, reject) => {
      abort = () => reject(signal?.reason);
      signal?.addEventListener("abort", abort, { once: true });
      timer = setTimeout(() => reject(expired()), remaining);
    });
    try {
      const result = await Promise.race([start(), stopped]);
      signal?.throwIfAborted();
      if (Date.now() >= end) throw expired();
      return result;
    } finally {
      clearTimeout(timer!);
      signal?.removeEventListener("abort", abort!);
    }
  }

  for (;;) {
    const result = await bounded(() =>
      bundler
        .request<BundlerMethod<"eth_getUserOperationReceipt">>({
          method: "eth_getUserOperationReceipt",
          params: [userOpHash],
        })
        .catch(() => bundlerFailure("eth_getUserOperationReceipt")),
    );
    if (result !== null) {
      const hash = result?.receipt?.transactionHash;
      if (!/^0x[0-9a-f]{64}$/i.test(hash))
        throw Error("Invalid bundler transaction hash");
      if ((await bounded(() => rpc.getChainId())) !== chainId)
        throw Error("Wrong receipt chain");
      const receipt = await bounded(() =>
        rpc.getTransactionReceipt({ hash }).catch((error) => {
          // An independent RPC can lag the bundler. Refresh the locator on
          // the next poll in case the operation was included elsewhere.
          if (error instanceof TransactionReceiptNotFoundError) return null;
          throw error;
        }),
      );
      if (receipt) {
        if (
          receipt.transactionHash.toLowerCase() !== hash.toLowerCase() ||
          receipt.status !== "success"
        )
          throw Error("Missing or reverted bundle transaction");
        checkSmartAccountReceipt(
          { account: address },
          entryPoint,
          receipt,
          userOpHash,
        );
        return receipt;
      }
    }
    let delay: ReturnType<typeof setTimeout> | undefined;
    try {
      await bounded(
        () =>
          new Promise<void>((resolve) => {
            delay = setTimeout(resolve, rpc.pollingInterval);
          }),
      );
    } finally {
      clearTimeout(delay);
    }
  }
}
