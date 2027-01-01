import { beforeAll, describe, expect, it } from "bun:test";
import { type Action, RevertError } from "@evmcrispr/sdk";
import {
  type Address,
  createPublicClient,
  encodeErrorResult,
  getAddress,
  getContractAddress,
  type PublicClient,
  padHex,
  parseAbi,
  toHex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { gnosis } from "viem/chains";
import {
  anvilUrl,
  CHAIN_ID,
  getEndpoint,
  getForkBlockNumber,
  loadEnv,
} from "../../../../scripts/anvil-config";
import {
  fetchForkBlock,
  type SimBackend,
  type SimBackendOpts,
} from "../../src/lib/backend";

const FORK_BLOCK_NUMBER = await getForkBlockNumber();

const ADDR = "0x64c007ba4ab6184753dc1e8e7263e8d06831c5f6";
const OTHER_ACCOUNT = "0x00000000000000000000000000000000000a11ce";
const WXDAI = "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d";

// Init code deploying a 10-byte runtime that returns 42.
const RUNTIME = "0x602a60005260206000f3" as const;
const INITCODE = `0x600a600c600039600a6000f3${RUNTIME.slice(2)}` as const;

/**
 * Conformance suite for in-process simulation backends. Both the ethereumjs
 * and revm backends must pass it with identical observable behavior; `prefix`
 * is the backend's admin-RPC cheatcode prefix (methods are suffix-matched, so
 * any prefix works — the suite uses the backend's canonical one).
 */
export function describeBackendSuite(
  name: string,
  prefix: string,
  createBackend: (opts: SimBackendOpts) => Promise<SimBackend>,
  {
    laterBlocks = false,
  }: {
    /** The engine runs in the blocks after the forked one (the rpc engine:
     *  a node simulates only those), so NUMBER, TIMESTAMP and BLOCKHASH are
     *  its own, not the forked block's. */
    laterBlocks?: boolean;
  } = {},
): void {
  let rpcUrl: string;

  async function makeBackend(
    blockNumber?: number,
  ): Promise<{ backend: SimBackend; client: PublicClient }> {
    const backend = await createBackend({
      upstreamRpcUrl: rpcUrl,
      blockNumber: blockNumber ?? FORK_BLOCK_NUMBER,
      chainId: CHAIN_ID,
    });
    const client = createPublicClient({
      chain: gnosis,
      transport: backend.transport,
      cacheTime: 0,
    });
    return { backend, client };
  }

  describe(name, () => {
    it("asks the upstream for block zero when pinned to genesis", async () => {
      const tags: string[] = [];
      const upstream = Bun.serve({
        port: 0,
        async fetch(req) {
          const { id, method, params } = (await req.json()) as {
            id: number;
            method: string;
            params: string[];
          };
          if (method === "eth_getBlockByNumber") tags.push(params[0]);
          const result =
            method === "eth_getBlockByNumber"
              ? { number: "0x0", timestamp: "0x1", gasLimit: "0x1c9c380" }
              : method === "eth_feeHistory"
                ? {
                    oldestBlock: "0x0",
                    baseFeePerBlobGas: ["0x3b9aca00", "0x2"],
                  }
                : method === "eth_blobBaseFee"
                  ? "0x77"
                  : null;
          return Response.json({ jsonrpc: "2.0", id, result });
        },
      });
      try {
        const backend = await createBackend({
          upstreamRpcUrl: upstream.url.href,
          blockNumber: 0,
          chainId: CHAIN_ID,
        });
        const client = createPublicClient({ transport: backend.transport });
        expect((await client.getBlock()).number).toBe(0n);
        expect((await client.getBlock({ blockTag: "pending" })).timestamp).toBe(
          1n,
        );
        await expect(client.getBlock({ blockNumber: 1n })).rejects.toThrow();
        expect(tags).toEqual(["0x0"]);
        expect(await client.getBlobBaseFee()).toBe(1_000_000_000n);
      } finally {
        upstream.stop(true);
      }
    });

    beforeAll(async () => {
      await loadEnv();
      const endpoint = getEndpoint();
      if (!endpoint)
        throw new Error(
          "EVMCRISPR_RPC_URL_100 or VITE_DRPC_API_KEY is required",
        );
      // Fork the runner's already pinned Anvil, rather than making every
      // backend repeat the same public RPC reads (and race rate limits).
      rpcUrl = anvilUrl();
    });

    // -------------------------------------------------------------------------
    // Creation
    // -------------------------------------------------------------------------

    it("creates backend with explicit block number", async () => {
      const { backend } = await makeBackend(FORK_BLOCK_NUMBER);
      expect(backend).toBeDefined();
      expect(backend.transport).toBeDefined();
      expect(typeof backend.handleAction).toBe("function");
    });

    it("creates backend resolving latest block", async () => {
      const backend = await createBackend({
        upstreamRpcUrl: rpcUrl,
        chainId: CHAIN_ID,
      });
      expect(backend).toBeDefined();
    });

    // -------------------------------------------------------------------------
    // Transport: basic RPC responses
    // -------------------------------------------------------------------------

    it("transport responds to eth_chainId", async () => {
      const { client } = await makeBackend();
      const chainId = await client.getChainId();
      expect(chainId).toBe(CHAIN_ID);
    });

    it("transport responds to eth_blockNumber", async () => {
      const { client } = await makeBackend();
      const blockNumber = await client.getBlockNumber();
      expect(blockNumber).toBe(BigInt(FORK_BLOCK_NUMBER));
    });

    // -------------------------------------------------------------------------
    // handleAction: setBalance
    // -------------------------------------------------------------------------

    it("setBalance sets balance readable via eth_getBalance", async () => {
      const { backend, client } = await makeBackend();
      const amount = 123456789000000000000n;
      await backend.handleAction({
        type: "rpc",
        method: `${prefix}_setBalance`,
        params: [ADDR, `0x${amount.toString(16)}`],
      });

      const balance = await client.getBalance({ address: ADDR });
      expect(balance).toBe(amount);
    });

    // -------------------------------------------------------------------------
    // handleAction: setCode
    // -------------------------------------------------------------------------

    it("setCode sets code readable via eth_getCode", async () => {
      const { backend, client } = await makeBackend();
      const bytecode = "0x600160005260206000f3";
      await backend.handleAction({
        type: "rpc",
        method: `${prefix}_setCode`,
        params: [ADDR, bytecode],
      });

      const code = await client.getCode({ address: ADDR });
      expect(code).toBeDefined();
      expect(code!.length).toBeGreaterThan(2);
    });

    // -------------------------------------------------------------------------
    // handleAction: setStorageAt
    // -------------------------------------------------------------------------

    it("CHAINID is the forked chain's id, in a call and in a transaction", async () => {
      const { backend, client } = await makeBackend();
      const reader = getAddress("0x00000000000000000000000000000000000c4a1d");
      // Returns CHAINID; with calldata, stores it at slot 0 instead.
      await backend.handleAction({
        type: "rpc",
        method: `${prefix}_setCode`,
        params: [reader, "0x3615600957465f55005b465f5260205ff3"],
      });
      const answer = await client.call({ to: reader, data: "0x" });
      expect(BigInt(answer.data ?? "0x0")).toBe(BigInt(CHAIN_ID));
      await backend.handleAction({ to: reader, from: ADDR, data: "0x01" });
      const stored = await client.getStorageAt({
        address: reader,
        slot: "0x0",
      });
      expect(BigInt(stored ?? "0x0")).toBe(BigInt(CHAIN_ID));
      expect(stored).toHaveLength(66);
    });

    // revm's alone: it once replayed a transaction once per cold read and
    // gave up at 512. The others never replayed, and fetch these 600 slots
    // one at a time from the test anvil's upstream (rpc through the anvil
    // as its node): about 120s each on a cold cache. OP's Upgrade 21 on
    // mainnet, hundreds of slots, ran on every engine (2026-11-12).
    it.skipIf(prefix !== "revm")(
      "runs a transaction that reads more cold state than one replay per read allows",
      async () => {
        // A large upgrade touches hundreds of cold slots and accounts; revm
        // once replayed the transaction once per read and gave up at 512.
        const { backend, client } = await makeBackend();
        const reader = getAddress("0x00000000000000000000000000000000005107e5");
        // Returns the sum of its storage slots 0..599.
        await backend.handleAction({
          type: "rpc",
          method: `${prefix}_setCode`,
          params: [
            reader,
            "0x600060005b80548201915060010180610258116004575060005260206000f3",
          ],
        });
        // Two slots set in the fork, the rest read cold from upstream (zero).
        for (const [slot, value] of [
          ["0x7", "0x5"],
          ["0x257", "0x9"],
        ]) {
          await backend.handleAction({
            type: "rpc",
            method: `${prefix}_setStorageAt`,
            params: [reader, slot, `0x${value.slice(2).padStart(64, "0")}`],
          });
        }
        const receipt = await backend.handleAction({
          from: ADDR,
          to: reader,
          data: "0x",
        } as Action);
        expect(receipt!.status).toBe("success");
        const answer = await client.call({ to: reader, data: "0x" });
        expect(BigInt(answer.data ?? "0x0")).toBe(14n);
      },
      120_000,
    );

    it("estimates against fork code without committing storage or consuming a nonce", async () => {
      const { backend, client } = await makeBackend();
      const to = getAddress("0x00000000000000000000000000000000000a5101");
      const nonce = await client.getTransactionCount({ address: ADDR });
      const setCode = async (code: string) =>
        backend.handleAction({
          type: "rpc",
          method: `${prefix}_setCode`,
          params: [to, code],
        });
      // The upstream account is empty. The fork's contract stores 7.
      await setCode("0x600760005500");
      const gas = await client.estimateGas({ account: ADDR, to });
      expect(gas).toBeGreaterThan(40_000n);
      expect(gas).toBeLessThan(80_000n);
      expect(await client.estimateGas({ account: ADDR, to })).toBe(gas);
      expect(await client.getTransactionCount({ address: ADDR })).toBe(nonce);
      expect(
        BigInt((await client.getStorageAt({ address: to, slot: "0x0" }))!),
      ).toBe(0n);
      await backend.handleAction({ from: ADDR, to, gas });
      expect(
        BigInt((await client.getStorageAt({ address: to, slot: "0x0" }))!),
      ).toBe(7n);
      await setCode("0x60006000fd");
      await expect(client.estimateGas({ account: ADDR, to })).rejects.toThrow(
        /revert/i,
      );
    });

    it("counts the transaction cost against an explicit gas limit", async () => {
      const { backend, client } = await makeBackend();
      const to = getAddress("0x00000000000000000000000000000000000a5104");
      await backend.handleAction({
        type: "rpc",
        method: `${prefix}_setCode`,
        params: [to, "0x600760005500"],
      });
      await expect(
        backend.handleAction({ from: ADDR, to, gas: 30_000n }),
      ).rejects.toThrow();
      expect(
        BigInt((await client.getStorageAt({ address: to, slot: "0x0" }))!),
      ).toBe(0n);
    });

    it("applies the calldata floor to both estimates and charged gas", async () => {
      const { backend, client } = await makeBackend();
      const to = getAddress("0x00000000000000000000000000000000000a5105");
      const data = "0x00ff";
      const gas = await client.estimateGas({ account: ADDR, to, data });
      expect(gas).toBe(21_050n);
      const receipt = await backend.handleAction({ from: ADDR, to, data, gas });
      expect(receipt?.gasUsed).toBe(gas);
    });

    it("starts each transaction with cold storage, even after a read", async () => {
      const { backend, client } = await makeBackend();
      const to = getAddress("0x00000000000000000000000000000000000a5103");
      await backend.handleAction({
        type: "rpc",
        method: `${prefix}_setCode`,
        params: [to, "0x6000545000"],
      });
      await client.call({ account: ADDR, to });
      for (let i = 0; i < 2; i++) {
        const receipt = await backend.handleAction({ from: ADDR, to });
        expect(receipt?.gasUsed).toBe(23_105n);
      }
    });

    it("returns enough gas to run a call before its storage refund", async () => {
      const { backend, client } = await makeBackend();
      const to = getAddress("0x00000000000000000000000000000000000a5102");
      // Set and clear a slot. The refund is applied only after execution.
      await backend.handleAction({
        type: "rpc",
        method: `${prefix}_setCode`,
        params: [to, "0x6007600055600060005500"],
      });
      const gas = await client.estimateGas({ account: ADDR, to });
      expect(gas).toBeGreaterThan(43_000n);
      expect(gas).toBeLessThan(90_000n);
      const receipt = await backend.handleAction({ from: ADDR, to, gas });
      expect(receipt?.gasUsed).toBe(34_570n);
    });

    it("setStorageAt sets storage readable via eth_getStorageAt", async () => {
      const { backend, client } = await makeBackend();
      const slot =
        "0x0000000000000000000000000000000000000000000000000000000000000001";
      const value =
        "0x00000000000000000000000000000000000000000000000000000000000000ff";
      await backend.handleAction({
        type: "rpc",
        method: `${prefix}_setStorageAt`,
        params: [ADDR, slot, value],
      });

      const stored = await client.getStorageAt({ address: ADDR, slot });
      expect(stored).toBe(value);
    });

    // -------------------------------------------------------------------------
    // handleAction: evm_increaseTime
    // -------------------------------------------------------------------------

    it("evm_increaseTime moves the next block, not the last one", async () => {
      const { backend, client } = await makeBackend();
      const before = await client.getBlockNumber();
      const head = await client.getBlock();
      expect(head.number).toBe(before);
      await backend.handleAction({
        type: "rpc",
        method: "evm_increaseTime",
        params: ["0xe10"],
      });
      const after = await client.getBlockNumber();
      expect(after).toBe(before);
      expect(await client.getBlock()).toEqual(head);
      await backend.handleAction({
        type: "rpc",
        method: `${prefix}_mine`,
        params: [],
      });
      expect((await client.getBlock()).timestamp).toBe(head.timestamp + 3600n);
    });

    // -------------------------------------------------------------------------
    // handleAction: mine
    // -------------------------------------------------------------------------

    it("mine increments block number", async () => {
      const { backend, client } = await makeBackend();
      const before = await client.getBlockNumber();
      await backend.handleAction({
        type: "rpc",
        method: `${prefix}_mine`,
        params: ["0x3"],
      });
      const after = await client.getBlockNumber();
      expect(after).toBe(before + 3n);
      expect((await client.getBlock()).number).toBe(after);
      expect((await client.getBlock({ blockNumber: after })).number).toBe(
        after,
      );
    });

    it("wait starts from the head after an override and keeps that block readable", async () => {
      const { backend, client } = await makeBackend();
      await backend.handleAction({
        type: "rpc",
        method: `${prefix}_setBalance`,
        params: [ADDR, "0x1234"],
      });
      const start = await client.getBlock();
      await backend.handleAction({
        type: "rpc",
        method: "evm_increaseTime",
        params: ["0x1"],
      });
      await backend.handleAction({
        type: "rpc",
        method: `${prefix}_mine`,
        params: [],
      });
      const end = await client.getBlock();
      expect(end.number).toBe(start.number + 1n);
      expect(end.timestamp).toBe(start.timestamp + 1n);
      expect(end.parentHash).toBe(start.hash);
      const prior = await client.getBlock({ blockNumber: start.number });
      expect(prior.timestamp).toBe(start.timestamp);
    });

    // -------------------------------------------------------------------------
    // handleAction: TransactionAction (state-changing call)
    // -------------------------------------------------------------------------

    it("reports where a transaction's value went, through internal calls", async () => {
      const { backend } = await makeBackend();
      const forwarder = getAddress(
        "0x00000000000000000000000000000000000f0a01",
      );
      const payee = getAddress("0x00000000000000000000000000000000000f0a02");
      // CALL(gas, payee, callvalue, 0, 0, 0, 0); STOP: the payee is in the
      // code, not in the transaction.
      await backend.handleAction({
        type: "rpc",
        method: `${prefix}_setCode`,
        params: [forwarder, `0x60006000600060003473${payee.slice(2)}5af100`],
      });
      await backend.handleAction({
        type: "rpc",
        method: `${prefix}_setBalance`,
        params: [ADDR, "0xde0b6b3a7640000"],
      });
      const receipt = await backend.handleAction({
        to: forwarder,
        from: ADDR,
        value: 4n,
      });
      const changes = Object.fromEntries(
        (receipt?.balanceChanges ?? []).map((c) => [
          getAddress(c.address),
          c.after - c.before,
        ]),
      );
      // The forwarder passed it on: its balance did not change.
      expect(changes).toEqual({ [getAddress(ADDR)]: -4n, [payee]: 4n });
    });

    it("a call that reverts keeps none of its writes, after a call of its own committed", async () => {
      const { backend, client } = await makeBackend();
      const [outer, middle, inner] = [
        "0x00000000000000000000000000000000000f0b01",
        "0x00000000000000000000000000000000000f0b02",
        "0x00000000000000000000000000000000000f0b03",
      ] as const;
      // CALL(gas, to, 0, 0, 0, 0, 0); POP
      const call = (to: string) => `5f5f5f5f5f73${to.slice(2)}5af150`;
      for (const [address, code] of [
        // SSTORE(0, 1); STOP
        [inner, "0x60015f5500"],
        // SSTORE(0, 1); call inner, which commits; REVERT(0, 0)
        [middle, `0x60015f55${call(inner)}5f5ffd`],
        // call middle, which reverts; SSTORE(0, 7); STOP
        [outer, `0x${call(middle)}60075f5500`],
      ] as const)
        await backend.handleAction({
          type: "rpc",
          method: `${prefix}_setCode`,
          params: [address, code],
        });
      await backend.handleAction({
        type: "rpc",
        method: `${prefix}_setBalance`,
        params: [ADDR, "0xde0b6b3a7640000"],
      });
      await backend.handleAction({ to: outer, from: ADDR, data: "0x" });
      const slot = async (address: `0x${string}`) =>
        BigInt(
          (await client.getStorageAt({
            address,
            slot: padHex("0x0", { size: 32 }),
          })) ?? 0,
        );
      expect(await slot(outer)).toBe(7n);
      expect(await slot(middle)).toBe(0n);
      expect(await slot(inner)).toBe(0n);
    });

    // -------------------------------------------------------------------------
    // Fees: a transaction that gives them pays its gas used; one that gives
    // none runs free
    // -------------------------------------------------------------------------

    // Gnosis' base fee is a few wei: the tip is of the same size.
    const TIP = 3n;
    const slot0 = async (client: PublicClient, address: `0x${string}`) => {
      const word = await client.getStorageAt({ address, slot: "0x0" });
      return !word || word === "0x" ? 0n : BigInt(word);
    };
    const PAYEE = getAddress("0x00000000000000000000000000000000000fee02");
    async function feeBackend() {
      const made = await makeBackend();
      const { baseFee } = await fetchForkBlock(
        rpcUrl,
        BigInt(FORK_BLOCK_NUMBER),
      );
      await made.backend.handleAction({
        type: "rpc",
        method: `${prefix}_setBalance`,
        params: [ADDR, "0xde0b6b3a7640000"],
      });
      return { ...made, baseFee };
    }
    const changesOf = (
      receipt: Awaited<ReturnType<SimBackend["handleAction"]>>,
    ) =>
      Object.fromEntries(
        (receipt?.balanceChanges ?? []).map((c) => [
          getAddress(c.address),
          c.after - c.before,
        ]),
      );

    it("a transaction that gives fees pays its gas used at the base fee plus its tip", async () => {
      const { backend, client, baseFee } = await feeBackend();
      expect(baseFee).toBeGreaterThan(0n);
      const before = await client.getBalance({ address: ADDR });
      const receipt = await backend.handleAction({
        to: PAYEE,
        from: ADDR,
        value: 4n,
        maxFeePerGas: baseFee * 2n + TIP,
        maxPriorityFeePerGas: TIP,
      });
      const fee = receipt!.gasUsed! * (baseFee + TIP);
      expect(receipt!.gasUsed).toBe(21_000n);
      expect(await client.getBalance({ address: ADDR })).toBe(
        before - 4n - fee,
      );
      // The fee is in what the transaction changed; no block producer is paid.
      expect(changesOf(receipt)).toEqual({
        [getAddress(ADDR)]: -4n - fee,
        [PAYEE]: 4n,
      });
    });

    it("a max fee caps the price, and the tip alone sets the max fee to the base fee plus it", async () => {
      const { backend, client, baseFee } = await feeBackend();
      const start = await client.getBalance({ address: ADDR });
      await backend.handleAction({
        to: PAYEE,
        from: ADDR,
        maxFeePerGas: baseFee + 1n,
        maxPriorityFeePerGas: TIP,
      });
      const capped = await client.getBalance({ address: ADDR });
      expect(capped).toBe(start - 21_000n * (baseFee + 1n));
      await backend.handleAction({
        to: PAYEE,
        from: ADDR,
        maxPriorityFeePerGas: TIP,
      });
      expect(await client.getBalance({ address: ADDR })).toBe(
        capped - 21_000n * (baseFee + TIP),
      );
    });

    it("a transaction that gives no fee runs free, and sees a zero gas price", async () => {
      const { backend, client } = await feeBackend();
      const reader = getAddress("0x00000000000000000000000000000000000fee03");
      // GASPRICE PUSH0 SSTORE STOP
      await backend.handleAction({
        type: "rpc",
        method: `${prefix}_setCode`,
        params: [reader, "0x3a5f5500"],
      });
      const before = await client.getBalance({ address: ADDR });
      await backend.handleAction({ to: reader, from: ADDR, value: 4n });
      expect(await client.getBalance({ address: ADDR })).toBe(before - 4n);
      expect(await slot0(client, reader)).toBe(0n);
    });

    it("a call sees the price a transaction with fees pays (GASPRICE)", async () => {
      const { backend, client, baseFee } = await feeBackend();
      const reader = getAddress("0x00000000000000000000000000000000000fee03");
      await backend.handleAction({
        type: "rpc",
        method: `${prefix}_setCode`,
        params: [reader, "0x3a5f5500"],
      });
      await backend.handleAction({
        to: reader,
        from: ADDR,
        maxFeePerGas: baseFee * 2n,
        maxPriorityFeePerGas: TIP,
      });
      expect(await slot0(client, reader)).toBe(baseFee + TIP);
    });

    it("a contract reads the forked block as the chain answers it, in a call", async () => {
      // On the chain itself, not the runner's anvil: anvil prices blobs by
      // mainnet's rules (Gnosis' minimum is 1 gwei, anvil answers 1).
      const chainRpc = getEndpoint()!;
      const backend = await createBackend({
        upstreamRpcUrl: chainRpc,
        blockNumber: FORK_BLOCK_NUMBER,
        chainId: CHAIN_ID,
      });
      const client = createPublicClient({
        chain: gnosis,
        transport: backend.transport,
        cacheTime: 0,
      });
      // What each returns, read on the chain itself at the forked block (an
      // eth_call with the same code overridden in). COINBASE is not among
      // them: a fork's is zero. NUMBER and TIMESTAMP stay the forked
      // block's in a transaction too.
      const OPS = {
        CHAINID: "46",
        GASLIMIT: "45",
        PREVRANDAO: "44",
        BLOBBASEFEE: "4a",
        ...(laterBlocks
          ? {}
          : {
              NUMBER: "43",
              TIMESTAMP: "42",
              "BLOCKHASH(n - 1)": "6001430340",
            }),
      };
      const answers: Record<string, [string, string]> = {};
      for (const [i, [name, op]] of Object.entries(OPS).entries()) {
        const reader = getAddress(
          `0x00000000000000000000000000000000000e${i.toString(16).padStart(4, "0")}`,
        );
        const code = `0x${op}5f5260205ff3` as const;
        await backend.handleAction({
          type: "rpc",
          method: `${prefix}_setCode`,
          params: [reader, code],
        });
        const ours = (await client.call({ to: reader, data: "0x" })).data;
        const response = (await (
          await fetch(chainRpc, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "eth_call",
              params: [
                { to: reader, data: "0x" },
                `0x${FORK_BLOCK_NUMBER.toString(16)}`,
                { [reader]: { code } },
              ],
            }),
          })
        ).json()) as { result: string };
        answers[name] = [String(ours), response.result];
      }
      for (const [name, [ours, chain]] of Object.entries(answers))
        expect({ name, value: ours }).toEqual({ name, value: chain });
    });

    it("refuses a max fee below the base fee, and a tip above the max fee", async () => {
      const { backend, baseFee } = await feeBackend();
      await expect(
        backend.handleAction({
          to: PAYEE,
          from: ADDR,
          maxFeePerGas: baseFee - 1n,
        }),
      ).rejects.toThrow(/is below the base fee/);
      await expect(
        backend.handleAction({
          to: PAYEE,
          from: ADDR,
          maxFeePerGas: baseFee * 2n,
          maxPriorityFeePerGas: baseFee * 2n + 1n,
        }),
      ).rejects.toThrow(/is higher than the max fee per gas/);
    });

    it("refuses a sender that cannot pay for its gas used, and keeps nothing of it", async () => {
      const { backend, client, baseFee } = await feeBackend();
      const poor = getAddress("0x00000000000000000000000000000000000fee04");
      await backend.handleAction({
        type: "rpc",
        method: `${prefix}_setBalance`,
        params: [poor, "0x1000"],
      });
      await expect(
        backend.handleAction({
          to: PAYEE,
          from: poor,
          value: 1n,
          maxFeePerGas: baseFee,
        }),
      ).rejects.toThrow(`${poor} cannot pay the fee: the gas used costs`);
      expect(await client.getBalance({ address: poor })).toBe(0x1000n);
      expect(await client.getBalance({ address: PAYEE })).toBe(0n);
    });

    it("executes a transaction action (approve on WXDAI)", async () => {
      const { backend } = await makeBackend();
      const approveData =
        "0x095ea7b3" +
        "000000000000000000000000000000000000000000000000000000000000dead" +
        "0000000000000000000000000000000000000000000000000de0b6b3a7640000";

      const action: Action = {
        to: WXDAI,
        data: approveData as `0x${string}`,
        from: ADDR,
      };

      await backend.handleAction(action);
    });

    // -------------------------------------------------------------------------
    // handleAction: plain CREATE deployment
    // -------------------------------------------------------------------------

    it("deploys plain CREATE contracts at successive account nonces", async () => {
      const { backend, client } = await makeBackend();
      const txCount = await client.getTransactionCount({
        address: ADDR,
        blockNumber: BigInt(FORK_BLOCK_NUMBER),
      });

      const receipt = await backend.handleAction({
        from: ADDR,
        data: INITCODE,
      } as Action);
      const first = getContractAddress({ from: ADDR, nonce: BigInt(txCount) });
      expect(await client.getCode({ address: first })).toBe(RUNTIME);
      // The receipt names the contract the deployment created.
      expect(receipt?.contractAddress?.toLowerCase()).toBe(first.toLowerCase());

      // A second deploy must land at exactly the next nonce — catches any
      // double nonce accounting in the backend.
      await backend.handleAction({ from: ADDR, data: INITCODE } as Action);
      const second = getContractAddress({
        from: ADDR,
        nonce: BigInt(txCount + 1),
      });
      expect(await client.getCode({ address: second })).toBe(RUNTIME);
      expect(await client.getTransactionCount({ address: ADDR })).toBe(
        txCount + 2,
      );
    });

    it("deploys at the nonce set for the sender", async () => {
      const { backend, client } = await makeBackend();
      const txCount = await client.getTransactionCount({
        address: ADDR,
        blockNumber: BigInt(FORK_BLOCK_NUMBER),
      });
      const nonce = txCount + 7;

      await expect(
        backend.handleAction({ from: ADDR, data: INITCODE, nonce } as Action),
      ).rejects.toThrow(`is ${txCount}, and the transaction has ${nonce}`);
      await backend.handleAction({
        type: "rpc",
        method: `${prefix}_setNonce`,
        params: [ADDR, toHex(nonce)],
      });
      await backend.handleAction({
        from: ADDR,
        data: INITCODE,
        nonce,
      } as Action);
      const at = getContractAddress({ from: ADDR, nonce: BigInt(nonce) });
      expect(await client.getCode({ address: at })).toBe(RUNTIME);
      expect(await client.getTransactionCount({ address: ADDR })).toBe(
        nonce + 1,
      );
    });

    it("runs a signed transaction (eth_sendRawTransaction) as its signer's, at its nonce", async () => {
      const { backend, client } = await makeBackend();
      // A creation signed without a chain id, as presigned deployments are:
      // its signer has sent nothing and holds nothing on the fork.
      const signer = privateKeyToAccount(generatePrivateKey());
      const raw = await signer.signTransaction({
        type: "legacy",
        data: INITCODE,
        gas: 100_000n,
        gasPrice: 0n,
        nonce: 0,
      });

      const receipt = await backend.handleAction({
        type: "rpc",
        method: "eth_sendRawTransaction",
        params: [raw],
      } as Action);
      expect(receipt?.status).toBe("success");
      const at = getContractAddress({ from: signer.address, nonce: 0n });
      expect(await client.getCode({ address: at })).toBe(RUNTIME);
    });

    it("refuses eth_sendRawTransaction without signed bytes", async () => {
      const { backend } = await makeBackend();
      await expect(
        backend.handleAction({
          type: "rpc",
          method: "eth_sendRawTransaction",
          params: [42],
        } as Action),
      ).rejects.toThrow("eth_sendRawTransaction takes signed bytes");
    });

    // -------------------------------------------------------------------------
    // handleAction: reverting transaction
    // -------------------------------------------------------------------------

    it("refuses value the sender lacks, and keeps the block, nonce and receipt of one that reverts", async () => {
      const { backend, client } = await makeBackend();
      const nonce = await client.getTransactionCount({ address: ADDR });
      const reverter = "0x00000000000000000000000000000000000e1118";
      for (const [method, ...params] of [
        ["setCode", reverter, "0x60006000fd"],
        ["setBalance", ADDR, "0x64"],
      ])
        await backend.handleAction({
          type: "rpc",
          method: `${prefix}_${method}`,
          params,
        });
      const start = await client.getBlock();
      await expect(
        backend.handleAction({ from: ADDR, to: reverter, value: 101n }),
      ).rejects.toThrow(
        `${getAddress(ADDR)} has 0.0000000000000001 XDAI on Gnosis, and the transaction sends 0.000000000000000101 XDAI`,
      );
      expect(await client.getBlock()).toEqual(start);
      expect(await client.getTransactionCount({ address: ADDR })).toBe(nonce);

      const error = await backend
        .handleAction({ from: ADDR, to: reverter, value: 100n })
        .then(
          () => undefined,
          (err) => err,
        );
      expect(error).toBeInstanceOf(RevertError);
      expect(error.blockNumber).toBe(start.number + 1n);
      const receipt = await client.getTransactionReceipt({
        hash: error.receipt.transactionHash,
      });
      expect(receipt).toMatchObject({
        status: "reverted",
        blockNumber: start.number + 1n,
        logs: [],
      });
      expect(await client.getBalance({ address: ADDR })).toBe(100n);
      expect(await client.getTransactionCount({ address: ADDR })).toBe(
        nonce + 1,
      );
      // The next deployment uses the nonce after the failed one.
      const deployed = await backend.handleAction({
        from: ADDR,
        data: INITCODE,
      });
      const at = getContractAddress({ from: ADDR, nonce: BigInt(nonce + 1) });
      expect(getAddress(deployed!.contractAddress!)).toBe(at);
      expect(await client.getCode({ address: at })).toBe(RUNTIME);
    });

    it("asks the sender for the fee of the gas used, whether it succeeds or not", async () => {
      const { backend, client } = await makeBackend();
      const reverter = "0x00000000000000000000000000000000000e1118";
      const { baseFeePerGas } = await client.getBlock();
      const price = baseFeePerGas! + 1n;
      const rpc = (method: string, ...params: unknown[]) =>
        backend.handleAction({
          type: "rpc",
          method: `${prefix}_${method}`,
          params,
        });
      await rpc("setCode", reverter, "0x60006000fd");
      const fees = {
        from: ADDR as Address,
        gas: 100_000n,
        maxFeePerGas: price * 50n,
        maxPriorityFeePerGas: 1n,
      };
      // A failing call costs its two pushes; a transfer, the 21,000 alone.
      for (const [to, used] of [
        [reverter, 21_006n],
        [OTHER_ACCOUNT, 21_000n],
      ] as const) {
        const cost = used * price;
        await rpc("setBalance", ADDR, toHex(cost - 1n));
        const before = await client.getBlock();
        await expect(backend.handleAction({ ...fees, to })).rejects.toThrow(
          "cannot pay the fee",
        );
        expect(await client.getBlock()).toEqual(before);
        expect(await client.getBalance({ address: ADDR })).toBe(cost - 1n);
        await rpc("setBalance", ADDR, toHex(cost + 2n));
        await backend.handleAction({ ...fees, to }).catch(() => {});
        expect(await client.getBalance({ address: ADDR })).toBe(2n);
        const [hash] = (await client.getBlock()).transactions;
        expect(await client.getTransactionReceipt({ hash })).toMatchObject({
          gasUsed: used,
          effectiveGasPrice: price,
          status: to === reverter ? "reverted" : "success",
        });
      }
    });

    it("throws on reverting transaction", async () => {
      const { backend } = await makeBackend();
      // withdraw(uint256) on WXDAI: sender has no WXDAI so require() fails
      const withdrawData =
        "0x2e1a7d4d" +
        "0000000000000000000000000000000000000000000000000000000000000001";
      const action: Action = {
        to: WXDAI,
        data: withdrawData as `0x${string}`,
        from: ADDR,
      };

      await expect(backend.handleAction(action)).rejects.toThrow(
        "Transaction reverted",
      );
    });

    it("decodes the on-chain revert reason into the error message", async () => {
      const { backend } = await makeBackend();
      const reverter = "0x00000000000000000000000000000000000e1118";
      const payload = encodeErrorResult({
        abi: parseAbi(["error Error(string)"]),
        errorName: "Error",
        args: ["nope"],
      });
      // Runtime: CODECOPY(dest=0, offset=12, len); REVERT(0, len) — the
      // ABI-encoded Error("nope") payload sits after the 12 code bytes.
      const len = ((payload.length - 2) / 2).toString(16).padStart(2, "0");
      const bytecode = `0x60${len}600c60003960${len}6000fd${payload.slice(2)}`;

      await backend.handleAction({
        type: "rpc",
        method: `${prefix}_setCode`,
        params: [reverter, bytecode],
      });

      // The message is exactly the decoded reason — no generic
      // "Transaction reverted:" prefix when the revert carries data.
      const err = await backend
        .handleAction({
          from: ADDR,
          to: reverter,
          data: "0x",
        } as Action)
        .then(() => null)
        .catch((e: Error) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err!.message).toBe("nope");
    });

    // -------------------------------------------------------------------------
    // eth_call reads modified state
    // -------------------------------------------------------------------------

    it("eth_call reads state modified by a prior transaction", async () => {
      const { backend, client } = await makeBackend();

      const spender = "0x000000000000000000000000000000000000dEaD";
      const amount = 1000000000000000000n;
      const approveData =
        "0x095ea7b3" +
        "000000000000000000000000000000000000000000000000000000000000dead" +
        "0000000000000000000000000000000000000000000000000de0b6b3a7640000";

      await backend.handleAction({
        to: WXDAI,
        data: approveData as `0x${string}`,
        from: ADDR,
      });

      const allowance = await client.readContract({
        address: WXDAI,
        abi: [
          {
            type: "function",
            name: "allowance",
            inputs: [
              { name: "owner", type: "address" },
              { name: "spender", type: "address" },
            ],
            outputs: [{ name: "", type: "uint256" }],
            stateMutability: "view",
          },
        ],
        functionName: "allowance",
        args: [ADDR, spender],
      });

      expect(allowance).toBe(amount);
    });

    // -------------------------------------------------------------------------
    // eth_call does not persist state
    // -------------------------------------------------------------------------

    it("eth_call does not persist state changes", async () => {
      const { backend, client } = await makeBackend();

      const amount = 500000000000000000000n;
      await backend.handleAction({
        type: "rpc",
        method: `${prefix}_setBalance`,
        params: [ADDR, `0x${amount.toString(16)}`],
      });

      const balanceBefore = await client.getBalance({ address: ADDR });
      expect(balanceBefore).toBe(amount);

      // eth_call (readContract) should not change state even if we query something
      await client.readContract({
        address: WXDAI,
        abi: [
          {
            type: "function",
            name: "balanceOf",
            inputs: [{ name: "", type: "address" }],
            outputs: [{ name: "", type: "uint256" }],
            stateMutability: "view",
          },
        ],
        functionName: "balanceOf",
        args: [ADDR],
      });

      const balanceAfter = await client.getBalance({ address: ADDR });
      expect(balanceAfter).toBe(amount);
    });

    // -------------------------------------------------------------------------
    // Unsupported RPC method
    // -------------------------------------------------------------------------

    it("throws on unsupported RPC method", async () => {
      const { backend } = await makeBackend();
      await expect(
        backend.handleAction({
          type: "rpc",
          method: "unsupported_method",
          params: [],
        }),
      ).rejects.toThrow("Unsupported RPC method");
    });

    // -------------------------------------------------------------------------
    // handleAction: synthetic receipts
    // -------------------------------------------------------------------------

    it("returns a synthetic receipt with logs for transactions", async () => {
      const { backend } = await makeBackend();
      const emitter = "0x00000000000000000000000000000000000e1117";
      const topic = `0x${"ab".repeat(32)}` as const;
      // PUSH32 <topic> PUSH1 0 PUSH1 0 LOG1 STOP — emits one empty-data LOG1.
      const bytecode = `0x7f${topic.slice(2)}60006000a100`;

      const setCodeReceipt = await backend.handleAction({
        type: "rpc",
        method: `${prefix}_setCode`,
        params: [emitter, bytecode],
      });
      expect(setCodeReceipt).toBeUndefined();

      const receipt = await backend.handleAction({
        from: ADDR,
        to: emitter,
        data: "0x",
      } as Action);

      expect(receipt).toBeDefined();
      expect(receipt!.status).toBe("success");
      expect(receipt!.logs).toHaveLength(1);
      expect(receipt!.logs[0].address.toLowerCase()).toBe(emitter);
      expect(receipt!.logs[0].topics).toEqual([topic]);
      expect(receipt!.logs[0].data).toBe("0x");
      // eth_simulateV1 assigns its own transaction and block hashes.
      // Neither identifies the synthetic transaction in this run.
      expect(receipt!.logs[0]).not.toHaveProperty("transactionHash");
      expect(receipt!.logs[0]).not.toHaveProperty("blockHash");
    });
  });
}
