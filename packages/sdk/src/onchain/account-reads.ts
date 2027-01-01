import {
  type Address,
  createPublicClient,
  custom,
  type EIP1193Parameters,
  getAddress,
  type Hex,
  isAddressEqual,
  keccak256,
  type PublicClient,
  type PublicRpcSchema,
} from "viem";
import { ErrorException, isChainFailure } from "../errors";
import { extractRevertData } from "../utils/error-capture";

/** Read account state at one height on the host's RPC. Restrict the transport
 * itself so even library helpers that omit a block tag use the same height. */
export async function pinAccountReads(
  rpc: PublicClient,
  chainId: number,
  signal?: AbortSignal,
): Promise<{
  client: PublicClient;
  chainId: number;
  blockNumber: string;
  signal?: AbortSignal;
}> {
  const options = { retryCount: 0, signal };
  async function request(args: EIP1193Parameters<PublicRpcSchema>) {
    signal?.throwIfAborted();
    try {
      const result = await rpc.request(args, options);
      signal?.throwIfAborted();
      return result;
    } catch (error) {
      signal?.throwIfAborted();
      // Keep reverts distinct from transport errors, without retaining an
      // endpoint, payload or contract-supplied URL in a cause or message.
      if (
        args.method === "eth_call" &&
        (isChainFailure(error) ||
          extractRevertData(error) ||
          (error instanceof Error && "code" in error && error.code === 3))
      )
        throw Object.assign(Error("execution reverted"), { code: 3 });
      throw new ErrorException(`upstream RPC failed for ${args.method}`);
    }
  }
  if (Number(await request({ method: "eth_chainId" })) !== chainId)
    throw new ErrorException("RPC chain does not match the script");
  const block = (await request({ method: "eth_blockNumber" })) as Hex;
  if (typeof block !== "string" || !/^0x[\da-f]+$/i.test(block))
    throw new ErrorException("Invalid block number");
  const client: PublicClient = createPublicClient({
    chain: rpc.chain,
    transport: custom(
      {
        async request(args: EIP1193Parameters<PublicRpcSchema>) {
          switch (args.method) {
            case "eth_getBalance":
              return request({
                method: args.method,
                params: [args.params[0], block],
              });
            case "eth_getCode":
              return request({
                method: args.method,
                params: [args.params[0], block],
              });
            case "eth_call":
              return request({
                method: args.method,
                params: [args.params[0], block],
              });
            case "eth_getStorageAt": {
              const word = await request({
                method: args.method,
                params: [args.params[0], args.params[1], block],
              });
              // Safe convenience reads otherwise default a missing word to zero.
              if (typeof word !== "string" || !/^0x[0-9a-f]{64}$/i.test(word))
                throw new ErrorException("Missing storage word");
              return word;
            }
            default:
              throw new ErrorException("Unexpected account inspection request");
          }
        },
      },
      { retryCount: 0 },
    ),
    ccipRead: false,
  });
  return { client, chainId, blockNumber: BigInt(block).toString(), signal };
}

type Snapshot = Awaited<ReturnType<typeof pinAccountReads>>;

/** Preserve an explicit empty byte string. A missing or malformed response
 * cannot establish that the address is empty. */
export async function readAccountCode(snapshot: Snapshot, address: Address) {
  const code = await snapshot.client.request({
    method: "eth_getCode",
    params: [address, "latest"],
  });
  snapshot.signal?.throwIfAborted();
  return typeof code === "string" && /^0x([\da-fA-F]{2})*$/.test(code)
    ? code
    : undefined;
}

function delegation(code: Hex | undefined) {
  if (code === "0x") return "eoa";
  if (!code) return "unknown";
  if (/^0xef0100[\da-f]{40}$/i.test(code)) return "eip7702";
  if (/^0xef0101[\da-f]{40}$/i.test(code)) return "eip7851-candidate";
  return /^0xef/i.test(code) ? "unknown" : "contract";
}

// Optional diagnostics may be unavailable on a restricted transport. Never
// include the provider's error or turn cancellation into a partial result.
async function optional<T>(snapshot: Snapshot, read: Promise<T>) {
  try {
    return await read;
  } catch {
    snapshot.signal?.throwIfAborted();
    return null;
  }
}

/** Protocol observations only. No ordinary RPC code read establishes EIP-7851
 * or EIP-8151 enforcement, destination trust or a successful application call. */
export async function inspectProtocolMigration(
  snapshot: Snapshot,
  address: Address,
  code: Hex | undefined,
) {
  const kind = delegation(code);
  const target =
    code && (kind === "eip7702" || kind === "eip7851-candidate")
      ? getAddress(`0x${code.slice(8)}`)
      : null;
  const [destination, balance] = await Promise.all([
    !target
      ? null
      : isAddressEqual(address, target)
        ? code
        : optional(snapshot, readAccountCode(snapshot, target)),
    optional(
      snapshot,
      snapshot.client.request({
        method: "eth_getBalance",
        params: [address, "latest"],
      }),
    ),
  ]);
  snapshot.signal?.throwIfAborted();
  const targetCodeHash =
    destination && destination !== "0x" ? keccak256(destination) : null;
  const blockers: string[] = [];
  if (target)
    blockers.push(
      targetCodeHash
        ? "Verify the delegation target against independent deployment pins."
        : "Delegation target code is missing or unreadable.",
    );
  if (kind === "eip7702")
    blockers.push("The original ECDSA key remains enabled.");
  if (kind === "eip7851-candidate")
    blockers.push(
      "Verify protocol enforcement before relying on key disablement.",
    );
  return {
    protocol: {
      kind,
      target,
      targetCodeHash,
      originalKey:
        kind === "eip7702"
          ? "enabled"
          : kind === "contract"
            ? "not-applicable"
            : "unknown",
      eip7851: "unverified",
      eip8151: "unverified",
    },
    balanceWei:
      typeof balance === "string" && /^0x[\da-f]+$/i.test(balance)
        ? BigInt(balance).toString()
        : null,
    application: "unknown",
    relay: "unknown",
    erc1271: "unknown",
    permit: "unknown",
    automaticRetry: false,
    blockers,
  } as const;
}
