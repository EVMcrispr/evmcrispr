import {
  type Address,
  concatHex,
  type Hex,
  hashMessage,
  hashTypedData,
  isAddressEqual,
  keccak256,
  type PublicClient,
  parseAbi,
  parseSignature,
  recoverAddress,
  serializeSignature,
  type WalletClient,
} from "viem";
import { toPackedUserOperation } from "viem/account-abstraction";
import type { PreparedUserOperation } from "./user-operation";

const adapterAbi = parseAbi([
  "function getSafeOp((address sender,uint256 nonce,bytes initCode,bytes callData,bytes32 accountGasLimits,uint256 preVerificationGas,bytes32 gasFees,bytes paymasterAndData,bytes signature),address) view returns (bytes,uint48,uint48,bytes)",
]);
export const validity = "0x000000000000000000000000" as const;

function safeOp({ profile, operation }: PreparedUserOperation) {
  const { sender, signature: _, ...fields } = operation;
  return {
    domain: { chainId: profile.chainId, verifyingContract: profile.adapter! },
    primaryType: "SafeOp",
    types: {
      SafeOp: [
        { name: "safe", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "initCode", type: "bytes" },
        { name: "callData", type: "bytes" },
        { name: "verificationGasLimit", type: "uint128" },
        { name: "callGasLimit", type: "uint128" },
        { name: "preVerificationGas", type: "uint256" },
        { name: "maxPriorityFeePerGas", type: "uint128" },
        { name: "maxFeePerGas", type: "uint128" },
        { name: "paymasterAndData", type: "bytes" },
        { name: "validAfter", type: "uint48" },
        { name: "validUntil", type: "uint48" },
        { name: "entryPoint", type: "address" },
      ],
    },
    message: {
      ...fields,
      safe: sender,
      initCode: "0x",
      paymasterAndData: "0x",
      validAfter: 0,
      validUntil: 0,
      entryPoint: profile.entryPoint,
    },
  } as const;
}

// The host identifies refusals and held requests by object identity.
// Discard transport wrappers, including their URLs, bodies and causes.
async function walletRequest<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (error) {
    let level = error;
    let control: unknown;
    for (let depth = 0; level && depth < 8; depth++) {
      const { name, code, cause } = level as {
        name?: string;
        code?: number;
        cause?: unknown;
      };
      // viem can wrap an HTTP JSON-RPC error in a 4001 refusal whose
      // message includes the transport URL and original signing request.
      if (name === "RpcRequestError" || name === "HttpRequestError")
        throw Error("Wallet request failed");
      if (
        code === 4001 ||
        name === "UserRejectedRequestError" ||
        name === "NotPassed" ||
        name === "AbortError"
      )
        control ??= level;
      level = cause;
    }
    if (!level && control) throw control;
    throw Error("Wallet request failed");
  }
}

export async function authorization(
  rpc: PublicClient,
  prepared: PreparedUserOperation,
) {
  const { profile, operation, userOpHash } = prepared;
  const message = { raw: userOpHash };
  const typed =
    profile.authority === "safe-owners" ? safeOp(prepared) : undefined;
  const hash = typed ? hashTypedData(typed) : hashMessage(message);
  if (typed) {
    const [data] = await rpc.readContract({
      address: profile.adapter!,
      abi: adapterAbi,
      functionName: "getSafeOp",
      args: [
        toPackedUserOperation({ ...operation, signature: validity }),
        profile.entryPoint,
      ],
    });
    if (keccak256(data) !== hash)
      throw Error("SafeOp differs from the verified adapter");
  }
  async function recover(raw: Hex) {
    if (!/^0x[0-9a-f]{130}$/i.test(raw))
      throw Error("Expected a 65-byte ECDSA signature");
    const signature = serializeSignature(parseSignature(raw));
    return { signature, owner: await recoverAddress({ hash, signature }) };
  }
  async function ordered(
    signatures: readonly Hex[],
    expected: readonly Address[],
  ) {
    if (signatures.length !== expected.length)
      throw Error("Incorrect signature count");
    const recovered = await Promise.all(signatures.map(recover));
    return expected.map((s) => {
      const match = recovered.find((r) => isAddressEqual(r.owner, s));
      if (!match) throw Error(`Missing valid signature for ${s}`);
      return match.signature;
    });
  }
  return {
    async sign(wallet: WalletClient, signer: Address, signal?: AbortSignal) {
      if (!prepared.signers.some((s) => isAddressEqual(s, signer)))
        throw Error("Signer was not selected for this operation");
      if ((await walletRequest(() => wallet.getChainId())) !== profile.chainId)
        throw Error("Wrong wallet chain");
      const account = wallet.account ?? signer;
      if (
        !(await walletRequest(() => wallet.getAddresses())).some((a) =>
          isAddressEqual(a, signer),
        ) ||
        (wallet.account && !isAddressEqual(wallet.account.address, signer))
      )
        throw Error("Wallet does not match the selected signer");
      signal?.throwIfAborted();
      const raw = await walletRequest(() =>
        typed
          ? wallet.signTypedData({ ...typed, account })
          : wallet.signMessage({ account, message }),
      );
      signal?.throwIfAborted();
      const { signature, owner } = await recover(raw);
      if (!isAddressEqual(owner, signer))
        throw Error("Wallet signature does not match the selected signer");
      return signature;
    },
    async checkOthers(signatures: readonly Hex[], signer: Address) {
      const others = prepared.signers.filter((s) => !isAddressEqual(s, signer));
      await ordered(signatures, others);
    },
    async assemble(signatures: readonly Hex[]) {
      const sorted = await ordered(signatures, prepared.signers);
      return typed ? concatHex([validity, ...sorted]) : sorted[0];
    },
  };
}
