import {
  createPublicClient,
  custom,
  type EIP1193Parameters,
  type Hex,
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
