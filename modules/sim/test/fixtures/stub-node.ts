import { numberToHex } from "viem";

/** What the stub chain holds at its only block. */
export interface StubAccount {
  balance?: bigint;
  nonce?: number;
  code?: `0x${string}`;
  storage?: Record<string, bigint>;
}

/**
 * A local node with one block and the accounts given: what an in-process
 * backend forks, without a chain or a public RPC. `asked` lists its requests,
 * a storage slot put in `silent` is never answered and one in `failing` is
 * answered with an error.
 */
export function stubNode(accounts: Record<string, StubAccount>) {
  const asked: { method: string; params: any[] }[] = [];
  /** Slots never answered, each with what to call when it is asked. */
  const silent = new Map<bigint, () => void>();
  const failing = new Set<bigint>();
  /** More fields of its block's header. */
  const head: Record<string, unknown> = {};
  /** What it answers to any other method. */
  const answers: Record<string, unknown> = {};
  const byAddress = new Map(
    Object.entries(accounts).map(([a, account]) => [a.toLowerCase(), account]),
  );
  const answer = ({ id, method, params = [] }: any) => {
    asked.push({ method, params });
    if (method === "eth_getStorageAt" && failing.has(BigInt(params[1])))
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -1, message: "no such slot" },
      };
    const account = byAddress.get(String(params[0]).toLowerCase());
    const results: Record<string, () => unknown> = {
      eth_getBlockByNumber: () => ({
        number: "0x64",
        timestamp: "0x1000",
        gasLimit: "0x1c9c380",
        baseFeePerGas: "0x7",
        ...head,
        hash: numberToHex(0x64, { size: 32 }),
      }),
      eth_chainId: () => answers.eth_chainId ?? "0x64",
      eth_getBalance: () => numberToHex(account?.balance ?? 0n),
      eth_getTransactionCount: () => numberToHex(account?.nonce ?? 0),
      eth_getCode: () => account?.code ?? "0x",
      eth_getStorageAt: () =>
        numberToHex(account?.storage?.[numberToHex(BigInt(params[1]))] ?? 0n, {
          size: 32,
        }),
    };
    const result = results[method]?.() ?? answers[method];
    return result !== undefined
      ? { jsonrpc: "2.0", id, result }
      : { jsonrpc: "2.0", id, error: { code: -32601, message: "not found" } };
  };
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as any;
      for (const { method, params } of [body].flat()) {
        const reached =
          method === "eth_getStorageAt" && silent.get(BigInt(params[1]));
        if (reached) {
          reached();
          await new Promise(() => {});
        }
      }
      return Response.json(
        Array.isArray(body) ? body.map(answer) : answer(body),
      );
    },
  });
  return {
    url: server.url.href,
    asked,
    silent,
    failing,
    answers,
    head,
    stop: () => server.stop(true),
  };
}
