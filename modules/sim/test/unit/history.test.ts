import { afterEach, describe, expect, it } from "bun:test";
import { type Action, RevertError } from "@evmcrispr/sdk";
import {
  createPublicClient,
  getContractAddress,
  type Hex,
  keccak256,
  numberToHex,
  pad,
  parseAbiItem,
  toHex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createEthereumJSBackend } from "../../src/lib/ethereumjs-backend";
import { createRevmBackend } from "../../src/lib/revm-backend";
import { stubNode } from "../fixtures/stub-node";

const SIGNER = privateKeyToAccount(`0x${"11".repeat(32)}`);
const FROM = SIGNER.address;
const ALICE = "0x00000000000000000000000000000000000a11ce";
/** Logs its block's number and time, and returns them. With any data it also
 *  writes slot 0, then reverts. */
const CLOCK = "0x2222222222222222222222222222222222222222";
const CLOCK_CODE = "0x435f524260205260405fa03660135760405ff35b60015f555f5ffd";
const PIN = 100n;
const T = 4096n;
const BASE_FEE = 7n;
const ETHER = 10n ** 18n;

const word = (n: bigint) => pad(toHex(n)).slice(2);
const call = (to: string, rest: object = {}): Action =>
  ({ from: FROM, to, ...rest }) as unknown as Action;
const wait = (seconds: number): Action[] => [
  { type: "rpc", method: "evm_increaseTime", params: [toHex(seconds)] },
  { type: "rpc", method: "evm_mine", params: [] },
];

let node: ReturnType<typeof stubNode> | undefined;
afterEach(() => node?.stop());

for (const [name, create] of [
  ["revm", createRevmBackend],
  ["ethereumjs", createEthereumJSBackend],
] as const)
  describe(`fork history (${name})`, () => {
    async function start({
      blockTime,
      balance = ETHER,
    }: {
      blockTime?: number;
      balance?: bigint;
    } = {}) {
      node = stubNode({
        [FROM]: { balance, nonce: 7 },
        [CLOCK]: { code: CLOCK_CODE },
      });
      const backend = await create({
        upstreamRpcUrl: node.url,
        chainId: 31337,
        blockTime,
      });
      const client = createPublicClient({
        transport: (o) => backend.transport({ ...o, retryCount: 0 }),
        cacheTime: 0,
      });
      const send = async (action: Action) =>
        (await backend.handleAction(action))!;
      const fails = (action: Action): Promise<any> =>
        backend.handleAction(action).then(
          () => {
            throw new Error("it should have been refused");
          },
          (error) => error,
        );
      const state = async () => {
        const { number, timestamp, hash } = await client.getBlock();
        return {
          number,
          timestamp,
          hash,
          nonce: await client.getTransactionCount({ address: FROM }),
          balance: await client.getBalance({ address: FROM }),
          alice: await client.getBalance({ address: ALICE }),
        };
      };
      return { backend, client, send, fails, state };
    }

    it("puts each transaction in a block of its own, which its contract and every later read agree on", async () => {
      const { client, send } = await start({ blockTime: 12_000 });
      const [one, two] = [await send(call(CLOCK)), await send(call(CLOCK))];
      for (const [i, sent] of [one, two].entries()) {
        const number = PIN + BigInt(i) + 1n;
        const timestamp = T + 12n * BigInt(i + 1);
        expect(sent.blockNumber).toBe(number);
        expect(sent.logs[0].data).toBe(`0x${word(number)}${word(timestamp)}`);
        const hash = sent.transactionHash!;
        const receipt = await client.getTransactionReceipt({ hash });
        const block = await client.getBlock({ blockNumber: number });
        expect(block).toMatchObject({ timestamp, transactions: [hash] });
        expect(await client.getBlock({ blockHash: block.hash })).toEqual(block);
        expect(receipt).toMatchObject({
          status: "success",
          blockHash: block.hash,
          blockNumber: number,
          transactionIndex: 0,
          gasUsed: sent.gasUsed!,
          cumulativeGasUsed: sent.gasUsed!,
        });
        expect(receipt.logs[0]).toMatchObject({
          logIndex: 0,
          transactionHash: hash,
          blockHash: block.hash,
          data: sent.logs[0].data,
        });
        expect(await client.getTransaction({ hash })).toMatchObject({
          blockHash: block.hash,
          from: FROM.toLowerCase(),
          to: CLOCK,
          nonce: 7 + i,
          input: "0x",
        });
      }
      const [first, second] = [
        await client.getBlock({ blockNumber: PIN + 1n }),
        await client.getBlock({ blockNumber: PIN + 2n }),
      ];
      expect(second.parentHash).toBe(first.hash);
      expect(first.parentHash).toBe(
        (await client.getBlock({ blockNumber: PIN })).hash,
      );
    });

    it("splits the logs at the pin and hides what was mined upstream after it", async () => {
      const { client, send } = await start();
      const log = (blockNumber: bigint) => ({
        address: CLOCK,
        topics: [],
        data: "0x",
        blockNumber: numberToHex(blockNumber),
        logIndex: "0x0",
        transactionIndex: "0x0",
        transactionHash: numberToHex(blockNumber, { size: 32 }),
        blockHash: numberToHex(blockNumber, { size: 32 }),
      });
      node!.answers.eth_getLogs = [log(99n)];
      const sent = await send(call(CLOCK));
      const logs = await client.getLogs({
        address: CLOCK,
        fromBlock: 90n,
        toBlock: "latest",
      });
      expect(logs.map((l) => l.transactionHash)).toEqual([
        numberToHex(99, { size: 32 }),
        sent.transactionHash!,
      ]);
      expect(
        node!.asked.find((a) => a.method === "eth_getLogs")!.params[0],
      ).toMatchObject({ fromBlock: "0x5a", toBlock: "0x64" });

      node!.asked.length = 0;
      const of = (filter: object) =>
        client.getLogs({ fromBlock: PIN + 1n, ...filter } as never);
      expect(await of({})).toHaveLength(1);
      expect(await of({ address: [CLOCK] })).toHaveLength(1);
      expect(await of({ address: ALICE })).toEqual([]);
      expect(
        await of({
          event: parseAbiItem("event Transfer(address,address,uint256)"),
        }),
      ).toEqual([]);
      expect(node!.asked.some((a) => a.method === "eth_getLogs")).toBe(false);

      // The same height on the real chain is another history.
      const hash = `0x${"ab".repeat(32)}` as Hex;
      const mined = (blockNumber: bigint) => ({ ...log(blockNumber), hash });
      for (const method of [
        "eth_getTransactionReceipt",
        "eth_getTransactionByHash",
      ])
        node!.answers[method] = mined(PIN + 1n);
      node!.answers.eth_getBlockByHash = { number: numberToHex(PIN + 1n) };
      const ask = (method: string) =>
        client.request({ method, params: [hash, false] } as never);
      expect(await ask("eth_getTransactionReceipt")).toBeNull();
      expect(await ask("eth_getTransactionByHash")).toBeNull();
      expect(await ask("eth_getBlockByHash")).toBeNull();
      node!.answers.eth_getTransactionReceipt = mined(PIN);
      expect(await ask("eth_getTransactionReceipt")).toMatchObject({ hash });
    });

    it("moves its clock by the chain's block time, and by a wait alone", async () => {
      const { client, send } = await start({ blockTime: 12_000 });
      const time = async () => (await client.getBlock()).timestamp - T;
      await send(call(ALICE));
      expect(await time()).toBe(12n);
      const reads = () =>
        client
          .call({ to: CLOCK })
          .then(({ data }) => BigInt(data!.slice(0, 66)));
      for (const action of wait(30)) await send(action);
      expect(await time()).toBe(42n);
      expect(await reads()).toBe(PIN + 2n);
      expect((await client.getBlock()).transactions).toEqual([]);
      await send(call(ALICE));
      expect(await time()).toBe(54n);
      // Earlier headers stay as they were.
      expect(
        (await client.getBlock({ blockNumber: PIN + 1n })).timestamp - T,
      ).toBe(12n);
      await client.estimateGas({ account: FROM, to: CLOCK });
      expect(await time()).toBe(54n);
    });

    it("adds up intervals below a second, and takes one second where the chain gives none", async () => {
      const quick = await start({ blockTime: 250 });
      const times: bigint[] = [];
      for (let i = 0; i < 4; i++) {
        await quick.send(call(ALICE));
        times.push((await quick.client.getBlock()).timestamp - T);
      }
      expect(times).toEqual([0n, 0n, 0n, 1n]);
      // A rolled back trial takes its part of a second with it.
      const restore = await quick.backend.snapshot();
      for (let i = 0; i < 3; i++) await quick.send(call(ALICE));
      await restore();
      await quick.send(call(ALICE));
      expect((await quick.client.getBlock()).timestamp - T).toBe(1n);
      node!.stop();
      for (const blockTime of [undefined, 0, -5, Number.NaN, Infinity]) {
        const { client, send } = await start({ blockTime });
        await send(call(ALICE));
        expect((await client.getBlock()).timestamp - T).toBe(1n);
        node!.stop();
      }
    });

    it("refuses a nonce that is not the sender's next one, and changes nothing", async () => {
      const { send, fails, state } = await start();
      const before = await state();
      for (const nonce of [6, 8]) {
        const { message } = await fails(call(ALICE, { value: 1n, nonce }));
        expect(message).toContain(FROM);
        expect(message).toMatch(new RegExp(`nonce.*7.*${nonce}|${nonce}.*7`));
        expect(await state()).toEqual(before);
      }
      await send(call(ALICE, { value: 1n, nonce: 7 }));
      expect(await state()).toMatchObject({ nonce: 8, alice: 1n });
      const after = await state();
      await fails(call(ALICE, { value: 1n, nonce: 7 }));
      expect(await state()).toEqual(after);
    });

    it("holds a signed transaction to its nonce too, and knows it by its own hash", async () => {
      const { client, backend, fails } = await start();
      const sign = (nonce: number) =>
        SIGNER.signTransaction({
          to: ALICE,
          value: 1n,
          nonce,
          gas: 21_000n,
          maxFeePerGas: 10n,
          maxPriorityFeePerGas: 1n,
          chainId: 31337,
        });
      const raw = (bytes: Hex): Action =>
        ({
          type: "rpc",
          method: "eth_sendRawTransaction",
          params: [bytes],
        }) as Action;
      await fails(raw(await sign(8)));
      const bytes = await sign(7);
      await backend.handleAction(raw(bytes));
      const receipt = await client.getTransactionReceipt({
        hash: keccak256(bytes),
      });
      expect(receipt).toMatchObject({
        gasUsed: 21_000n,
        effectiveGasPrice: BASE_FEE + 1n,
      });
      expect(await client.getBalance({ address: FROM })).toBe(
        ETHER - 1n - 21_000n * (BASE_FEE + 1n),
      );
      await fails(raw(bytes));
    });

    it("sets a nonce where the script asks for it", async () => {
      const { backend, client, send } = await start();
      const restore = await backend.snapshot();
      await send({
        type: "rpc",
        method: "anvil_setNonce",
        params: [FROM, "0x2a"],
      } as Action);
      const deployed = await send({
        from: FROM,
        data: "0x5f5ff3",
        nonce: 42,
      } as unknown as Action);
      expect(deployed.contractAddress!.toLowerCase()).toBe(
        getContractAddress({ from: FROM, nonce: 42n }).toLowerCase(),
      );
      expect(await client.getTransactionCount({ address: FROM })).toBe(43);
      await restore();
      expect(await client.getTransactionCount({ address: FROM })).toBe(7);
    });

    it("asks the sender for the value, and for a fee only when one is given", async () => {
      const { send, fails, state } = await start();
      const before = await state();
      const short = await fails(
        call(ALICE, { value: ETHER + 1n, gas: 100_000n }),
      );
      expect(short).not.toBeInstanceOf(RevertError);
      expect(short.message).toContain(FROM);
      expect(await state()).toEqual(before);
      await send(call(ALICE, { value: ETHER, gas: 100_000n }));
      expect(await state()).toMatchObject({ balance: 0n, alice: ETHER });
    });

    it("asks for the fee of the gas used, not of the limit", async () => {
      const price = BASE_FEE + 1n;
      const fees = {
        value: 5n,
        gas: 100_000n,
        maxFeePerGas: 1000n,
        maxPriorityFeePerGas: 1n,
      };
      const cost = 5n + 21_000n * price;
      const exact = await start({ balance: cost });
      const sent = await exact.send(call(ALICE, fees));
      expect(sent.effectiveGasPrice).toBe(price);
      expect(await exact.state()).toMatchObject({ balance: 0n, alice: 5n });
      node!.stop();
      const short = await start({ balance: cost - 1n });
      const before = await short.state();
      await short.fails(call(ALICE, fees));
      expect(await short.state()).toEqual(before);
    });

    it("keeps the receipt, the nonce and the fee of a transaction that reverts, and nothing it did", async () => {
      const { client, send, fails, state } = await start();
      const error = await fails(
        call(CLOCK, {
          data: "0x01",
          value: 3n,
          gas: 100_000n,
          maxFeePerGas: 10n,
          maxPriorityFeePerGas: 1n,
        }),
      );
      expect(error).toBeInstanceOf(RevertError);
      expect(error.receipt).toMatchObject({
        status: "reverted",
        blockNumber: PIN + 1n,
        logs: [],
      });
      const receipt = await client.getTransactionReceipt({
        hash: error.receipt.transactionHash,
      });
      expect(receipt.status).toBe("reverted");
      expect(receipt.gasUsed).toBeGreaterThan(21_000n);
      expect(await state()).toMatchObject({
        number: PIN + 1n,
        nonce: 8,
        balance: ETHER - receipt.gasUsed * (BASE_FEE + 1n),
      });
      expect(await client.getBalance({ address: CLOCK })).toBe(0n);
      expect(await client.getStorageAt({ address: CLOCK, slot: "0x0" })).toBe(
        `0x${word(0n)}`,
      );
      expect(await client.getLogs({ fromBlock: PIN + 1n })).toEqual([]);
      const deployed = await send({
        from: FROM,
        data: "0x5f5ff3",
      } as unknown as Action);
      expect(deployed.contractAddress!.toLowerCase()).toBe(
        getContractAddress({ from: FROM, nonce: 8n }).toLowerCase(),
      );
    });

    it("forgets the blocks, receipts and nonces of a discarded trial", async () => {
      const { backend, client, send, fails, state } = await start();
      const kept = await send(call(ALICE, { value: 1n }));
      const before = await state();
      const restore = await backend.snapshot();
      const lost = await send(call(CLOCK));
      const reverted = (await fails(call(CLOCK, { data: "0x01" }))).receipt;
      for (const action of wait(30)) await send(action);
      await restore();
      expect(await state()).toEqual(before);
      node!.answers.eth_getTransactionReceipt = null;
      for (const hash of [lost.transactionHash, reverted.transactionHash])
        await expect(
          client.getTransactionReceipt({ hash: hash! }),
        ).rejects.toThrow("could not be found");
      const receipt = await client.getTransactionReceipt({
        hash: kept.transactionHash!,
      });
      expect(receipt.blockNumber).toBe(PIN + 1n);
    });
  });
