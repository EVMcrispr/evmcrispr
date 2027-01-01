import {
  type Address,
  createPublicClient,
  http,
  isAddressEqual,
  type PublicClient,
} from "viem";
import { address, hash, quantity } from "./native";
import type {
  NativeConfig,
  NativeContext,
  NativeInfo,
  NativeIntent,
  NativeReceipt,
  NativeReview,
} from "./native-types";

// Compare structured-clone data without losing bigint types or depending on
// the order of object keys across the worker and JSON boundaries.
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    !a ||
    !b ||
    typeof a !== "object" ||
    typeof b !== "object" ||
    Array.isArray(a) !== Array.isArray(b) ||
    (Array.isArray(a) && Array.isArray(b) && a.length !== b.length)
  )
    return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (k) => Object.hasOwn(b, k) && same(Reflect.get(a, k), Reflect.get(b, k)),
    )
  );
}

const fetchOptions = {
  redirect: "error",
  credentials: "omit",
  referrerPolicy: "no-referrer",
} as const;
export function nativeClient(config: NativeConfig): PublicClient {
  return createPublicClient({
    transport: http(config.rpcUrl, {
      fetchOptions,
      retryCount: 0,
      onFetchResponse(response) {
        if (response.headers.get("X-Frames-Session") !== config.sessionId)
          throw Error("Wrong local Frames read session");
      },
    }),
    ccipRead: false,
  });
}

interface Calls {
  native_info: [[NativeConfig["sessionId"]], NativeInfo];
  native_prepare: [[NativeIntent], NativeReview];
  native_receipt: [[NativeContext], NativeReceipt | null];
  native_commit: [[NativeIntent, NativeReview["digest"]], NativeReceipt];
}

export class Refused extends Error {}

export async function request<M extends keyof Calls>(
  config: NativeConfig,
  method: M,
  params: Calls[M][0],
  signal?: AbortSignal,
  token?: string,
): Promise<Calls[M][1]> {
  const timeout = AbortSignal.timeout(120000);
  const headers = new Headers({ "Content-Type": "application/json" });
  if (method === "native_commit" && token)
    headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(config.rpcUrl, {
    ...fetchOptions,
    method: "POST",
    headers,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (response.status === 403)
    throw new Refused("Local Frames request refused");
  if (!response.ok) throw Error("Local Frames RPC failed");
  const result = await response.json();
  if (result?.jsonrpc !== "2.0" || result.id !== 1)
    throw Error("Invalid local Frames response");
  if (result.error) throw new Refused("Local Frames request refused");
  if (!("result" in result)) throw Error("Missing local Frames response");
  return result.result;
}

export function checkInfo(config: NativeConfig, info: NativeInfo) {
  const { profile, owners, threshold, validator, validatorSigner } = info;
  const single = profile === "kernel" || profile === "nexus";
  const adapter = profile === "safe7579" || profile === "protected";
  if (
    info.sessionId !== config.sessionId ||
    info.genesisHash !== config.deployment.genesisHash ||
    !Number.isSafeInteger(info.revision) ||
    info.revision < 0 ||
    !quantity(info.nonce) ||
    !quantity(info.balance) ||
    !address(info.account) ||
    (!single && !adapter && profile !== "plain") ||
    threshold !== (single ? 1 : 2) ||
    !Array.isArray(owners) ||
    owners.length !== (single ? 1 : 3) ||
    !owners.every(address) ||
    new Set(owners.map((o) => o.toLowerCase())).size !== owners.length ||
    (adapter
      ? !address(validator) || !address(validatorSigner)
      : validator !== undefined || validatorSigner !== undefined)
  )
    throw Error("Invalid local Frames session or authority");
}

export function authority(info: NativeInfo, validator?: Address) {
  if (validator) {
    if (!info.validator || !isAddressEqual(info.validator, validator))
      throw Error("Validator is not qualified for this session wallet");
    return "safe-k1";
  }
  return info.profile === "kernel"
    ? "kernel-ecdsa"
    : info.profile === "nexus"
      ? "nexus-k1"
      : "safe-owners";
}

export async function rehearse(
  config: NativeConfig,
  intent: NativeIntent,
  signal?: AbortSignal,
) {
  const review = await request(config, "native_prepare", [intent], signal);
  const { info, signers, execution, gasLimits } = review;
  checkInfo(config, info);
  if (
    !same(intent, review.intent) ||
    !isAddressEqual(intent.account, info.account) ||
    !hash(review.txHash) ||
    !hash(review.digest) ||
    review.priorityFee !== "1" ||
    !["success", "reverted"].includes(execution)
  )
    throw Error("Invalid local Frames review");
  const role = authority(info, intent.validator);
  const selected =
    role === "safe-owners"
      ? intent.signers
      : role === "safe-k1"
        ? [info.validatorSigner!]
        : info.owners;
  if (
    !selected ||
    !Array.isArray(signers) ||
    selected.length !== signers.length ||
    (role !== "safe-owners" && intent.signers !== undefined) ||
    selected.some(
      (s, i) =>
        !address(signers[i]) ||
        !isAddressEqual(s, signers[i]) ||
        (role === "safe-owners" &&
          !info.owners.some((o) => isAddressEqual(o, s))),
    )
  )
    throw Error("Wrong local Frames signer selection");
  // Check the independently replayed frame limits before displaying them.
  // Kernel and protected Safe batch inside one self-call.
  const batch = info.profile === "kernel" || info.profile === "protected";
  const expected = [
    ...selected.map(() => ({ execution: "3100", state: "0" })),
    { execution: selected.length === 2 ? "93800" : "96900", state: "0" },
    ...(batch
      ? [
          {
            execution: info.profile === "kernel" ? "1000000" : "2000000",
            state: "500000",
          },
        ]
      : intent.calls.map(() => ({ execution: "100000", state: "500000" }))),
  ];
  if (!same(gasLimits, expected))
    throw Error("Unexpected local Frames gas limits");
  if (
    intent.calls.reduce(
      (sum, c) => sum + BigInt(c.value),
      BigInt(intent.maxFeeWei),
    ) > BigInt(info.balance)
  )
    throw Error("Insufficient funds for payments and fee cap");
  return review;
}
