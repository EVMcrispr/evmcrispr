import "../../setup";
import { beforeAll, describe, expect, it } from "bun:test";
import type { Action, TransactionAction } from "@evmcrispr/sdk";
import { BindingsSpace } from "@evmcrispr/sdk";
import type { Entry } from "@evmcrispr/sdk/host";
import {
  COMPOSABLE_EXECUTOR_ADDRESS,
  COMPOSABLE_STORAGE_ADDRESS,
} from "@evmcrispr/sdk/onchain";
import {
  getPublicClient,
  getTransports,
  getWalletClients,
} from "@evmcrispr/test-utils";
import { boxListener, evml, Interpreter } from "@evmcrispr/test-utils/evml";
import { installAssertionsCore } from "@evmcrispr/test-utils/onchain";
import type { Address, TransactionReceipt } from "viem";
import { erc20Abi, parseAbi, parseEventLogs } from "viem";
import { gnosis } from "viem/chains";
import artifacts from "../../../../../packages/test-utils/src/onchain/fixtures/erc8211.json";
import { COW_VAULT_RELAYER } from "../../../src/order/api";
import {
  COMPOSABLE_COW,
  COW_FALLBACK,
  cowAbi,
  cowTwap,
  decodeSchedule,
  orderHash,
} from "../../../src/twap/cow";
import { findReference } from "../../../src/twap/reference";
import { GNO, plannedTwap, WXDAI, ZERO_ADDRESS } from "../../fixtures";

const client = getPublicClient();
const wallet = getWalletClients()[7];
const me = wallet.account!.address;
const ONE = 10n ** 18n;

interface Ran {
  interpreter: Interpreter;
  receipts: TransactionReceipt[];
  boxes: Entry[];
  planned: Action[];
}

/** Runs a script from the account, for real unless it is only `prepared`. */
async function run(source: string, prepared = false): Promise<Ran> {
  const receipts: TransactionReceipt[] = [];
  const boxes: Entry[] = [];
  const interpreter = new Interpreter(evml.registry, {
    account: me,
    transports: getTransports(),
    follow: false,
    onEntry: boxListener((box) => boxes.push(box)),
  });
  interpreter.switchChainId(100);
  const planned = await interpreter.interpret(
    `load safe\nload cow\n${source}`,
    prepared
      ? undefined
      : async (action: Action) => {
          const { to, data, value } = action as TransactionAction;
          const hash = await wallet.sendTransaction({
            account: wallet.account!,
            chain: gnosis,
            to,
            data,
            value,
            gas: 15_000_000n,
          });
          const receipt = await client.waitForTransactionReceipt({ hash });
          receipts.push(receipt);
          return receipt;
        },
  );
  // The box of an order follows it in the background.
  await new Promise((resolve) => setTimeout(resolve, 50));
  return { interpreter, receipts, boxes, planned };
}

let salt = BigInt(Date.now()) * 1000n;
/** A new Safe of the account that holds `amount` WXDAI. */
async function newSafe(amount: bigint): Promise<Address> {
  const { interpreter } = await run(
    `safe:new @me --salt ${salt++} -> ProxyCreation(address indexed,address) [$safe]
${amount ? `exec ${WXDAI} "transfer(address,uint256)" $safe ${amount}` : ""}`,
  );
  return String(interpreter.getBinding("$safe", BindingsSpace.USER)) as Address;
}
const block = (safe: string, body: string) =>
  `safe:execute ${safe} --allow-fallback-handler-to ${COW_FALLBACK} !(\n${body}\n)`;
const PRICE = 3n * 10n ** 15n + 1n;
const twap = (
  amount: string | bigint = "max",
  {
    name = "$order!",
    token = WXDAI as string,
    limit = `--min-price ${PRICE}`,
  } = {},
) =>
  `  cow:twap ${amount} ${token} to ${GNO} --parts 3 --every 3600 ${limit} --offline true => [${name}]`;

/** The orders a transaction registered. */
const registered = (receipt: TransactionReceipt) =>
  parseEventLogs({
    abi: cowAbi,
    eventName: "ConditionalOrderCreated",
    logs: receipt.logs.filter(
      ({ address }) => address.toLowerCase() === COMPOSABLE_COW.toLowerCase(),
    ),
  }).map(({ args }) => ({
    owner: args.owner,
    hash: orderHash(args.params),
    schedule: decodeSchedule(args.params),
  }));
const balance = (token: Address, account: Address) =>
  client.readContract({
    address: token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [account],
  });
const allowance = (account: Address) =>
  client.readContract({
    address: WXDAI,
    abi: erc20Abi,
    functionName: "allowance",
    args: [account, COW_VAULT_RELAYER],
  });
/** What a part buys at least, rounded up. */
const atLeast = (part: bigint) => (part * PRICE + ONE - 1n) / ONE;
const isOrder = (safe: Address) =>
  `  assert [${COMPOSABLE_COW}::!{singleOrders(address,bytes32)(bool) ${safe} $order!} == true]`;
const orders = async ({ interpreter }: Ran) =>
  (
    (await interpreter.getModule("cow")) as unknown as {
      twapOrders: Map<string, unknown>;
    }
  ).twapOrders.size;

describe("Cow > cow:twap max in a smart block", () => {
  beforeAll(async () => {
    for (const [address, code] of [
      [COMPOSABLE_EXECUTOR_ADDRESS, artifacts.executor],
      [COMPOSABLE_STORAGE_ADDRESS, artifacts.storage],
    ])
      await client.request({
        method: "anvil_setCode" as never,
        params: [address, code] as never,
      });
    await installAssertionsCore(client);
    const hash = await wallet.writeContract({
      account: wallet.account!,
      chain: gnosis,
      address: WXDAI,
      abi: parseAbi(["function deposit() payable"]),
      functionName: "deposit",
      value: 300n * ONE,
    });
    await client.waitForTransactionReceipt({ hash });
  });

  it("sells what the Safe holds at that line, and names its hash for the next", async () => {
    // Neither the parts nor the price of one come out even.
    const held = 10n * ONE + 7n;
    const safe = await newSafe(held);
    const ran = await run(
      block(
        safe,
        `  exec ${WXDAI} "transfer(address,uint256)" @me 4e18\n${twap()}\n${isOrder(safe)}`,
      ),
    );
    const [order] = registered(ran.receipts[0]);
    const part = (held - 4n * ONE) / 3n;
    expect(order.owner).toBe(safe);
    expect(order.schedule).toMatchObject({
      sellToken: WXDAI,
      receiver: safe,
      partSellAmount: part,
      minPartLimit: atLeast(part),
      t0: 0n,
      n: 3n,
      t: 3600n,
    });
    expect(await allowance(safe)).toBe(part * 3n);
    expect(await balance(WXDAI, safe)).toBe(held - 4n * ONE);
    // The box of the order says its hash, by which it is read and cancelled.
    expect(ran.boxes.map(({ detail }) => detail).join("\n")).toContain(
      order.hash,
    );
    const ref = await findReference(client, 100, order.hash);
    expect((await cowTwap.status(client, ref)).registered).toBe(true);
    await run(
      block(safe, `  cow:twap-cancel ${order.hash}`).replace("!(", "("),
    );
    expect((await cowTwap.status(client, ref)).registered).toBe(false);
  }, 60000);

  it("sells what the Safe holds when a proposal is executed", async () => {
    const safe = await newSafe(6n * ONE);
    const ran = await run(`safe:propose-offline ${safe} !(
${twap()}
) => [$proposal]
exec ${WXDAI} "transfer(address,uint256)" ${safe} 3e18
safe:execute ${safe} $proposal --allow-fallback-handler-to ${COW_FALLBACK}`);
    const [order] = registered(ran.receipts.at(-1)!);
    expect(order.schedule.partSellAmount).toBe(3n * ONE);
    expect(order.schedule.minPartLimit).toBe(atLeast(3n * ONE));
    expect(await allowance(safe)).toBe(9n * ONE);
    // What was only proposed made no order that the run knows.
    expect(await orders(ran)).toBe(0);
  }, 60000);

  it("wraps the native token it sells, and leaves the rest", async () => {
    const safe = await newSafe(0n);
    const ran = await run(
      `send ${safe} --value ${7n * ONE + 1n}\n${block(safe, twap("max", { token: ZERO_ADDRESS }))}`,
    );
    const [order] = registered(ran.receipts.at(-1)!);
    const part = (7n * ONE + 1n) / 3n;
    expect(order.schedule.partSellAmount).toBe(part);
    expect(await balance(WXDAI, safe)).toBe(part * 3n);
    expect(await client.getBalance({ address: safe })).toBe(
      7n * ONE + 1n - part * 3n,
    );
  }, 60000);

  it("fails whole when there is not one base unit for each part", async () => {
    const safe = await newSafe(2n);
    const before = await client.getTransactionCount({ address: safe });
    let failed: unknown;
    await run(block(safe, twap())).catch((err) => {
      failed = err;
    });
    expect(String(failed)).toMatch(/revert|fail/i);
    expect(await client.getTransactionCount({ address: safe })).toBe(before);
    expect(await allowance(safe)).toBe(0n);
    // One more is enough.
    const ran = await run(
      `exec ${WXDAI} "transfer(address,uint256)" ${safe} 1\n${block(safe, twap())}`,
    );
    expect(registered(ran.receipts.at(-1)!)[0].schedule).toMatchObject({
      partSellAmount: 1n,
      minPartLimit: 1n,
    });
  }, 60000);

  it("leaves what an earlier order of the block sells", async () => {
    const safe = await newSafe(10n * ONE);
    const ran = await run(
      block(safe, `${twap(6n * ONE, { name: "$first" })}\n${twap()}`),
    );
    expect(
      registered(ran.receipts[0]).map(
        ({ schedule }) => schedule.partSellAmount,
      ),
    ).toEqual([2n * ONE, (4n * ONE) / 3n]);
    expect(await allowance(safe)).toBe(6n * ONE + ((4n * ONE) / 3n) * 3n);
  }, 60000);

  const unknown = "an amount of WXDAI that is known only once";

  it("is the last order of its token in a block", async () => {
    const safe = await newSafe(10n * ONE);
    for (const second of [
      twap("max", { name: "$second!" }),
      twap(3n * ONE, { name: "$second" }),
    ])
      await expect(
        run(block(safe, `${twap()}\n${second}`), true),
      ).rejects.toThrow(unknown);
  }, 60000);

  it("lets no other order of its token be made before it is mined", async () => {
    const safe = await newSafe(9n * ONE);
    const fixed = block(safe, twap(6n * ONE, { name: "$second" }));
    for (const second of [block(safe, twap()), fixed, fixed.replace("!(", "(")])
      await expect(
        run(`${block(safe, twap())}\n${second}`, true),
      ).rejects.toThrow(unknown);
    // Of another Safe, or only proposed, it does not count.
    const other = await newSafe(9n * ONE);
    await run(`${block(safe, twap())}\n${block(other, twap())}`, true);
    await run(
      `safe:propose-offline ${safe} !(\n${twap()}\n) => [_]\n${block(safe, twap())}`,
      true,
    );
  }, 60000);

  it("holds back nothing once its transaction reverted", async () => {
    const safe = await newSafe(2n);
    const ran = await run(
      `${block(safe, twap())} -?!> $reverted
exec ${WXDAI} "transfer(address,uint256)" ${safe} ${9n * ONE - 2n}
${block(safe, twap())}
${block(safe, twap(6n * ONE, { name: "$second" }))}`,
    );
    expect(registered(ran.receipts.at(-2)!)[0].schedule.partSellAmount).toBe(
      3n * ONE,
    );
    expect(await allowance(safe)).toBe(15n * ONE);
  }, 60000);

  it("is not taken for an order before it that looks the same", async () => {
    const safe = await newSafe(9n * ONE);
    const limit = `--min-price ${PRICE} --salt 0x${"5a".repeat(32)}`;
    const ran = await run(
      block(
        safe,
        `${twap(3n * ONE, { name: "$first", limit })}\n${twap("max", { limit })}`,
      ),
    );
    const [first, last] = registered(ran.receipts[0]);
    expect(last.schedule.partSellAmount).toBe(2n * ONE);
    const said = ran.boxes.map(({ detail }) => detail).join("\n");
    expect(said).toContain(`Order ${last.hash}`);
    expect(said).not.toContain(`Order ${first.hash}`);
  }, 60000);

  it("says its price limit in tokens", async () => {
    const safe = await newSafe(9n * ONE);
    const { boxes } = await run(block(safe, twap()));
    expect(boxes.map(({ detail }) => detail).join("\n")).toContain(
      "At least 0.003000000000000001 GNO for each WXDAI",
    );
  }, 60000);

  it("counts in what the next block approves", async () => {
    const safe = await newSafe(9n * ONE);
    await run(`${block(safe, twap())}
exec ${WXDAI} "transfer(address,uint256)" ${safe} 6e18
${block(safe, twap(6n * ONE, { name: "$second" }))}`);
    expect(await allowance(safe)).toBe(15n * ONE);
  }, 60000);

  it("asks for a price, offline, as no quote is for an amount not known", async () => {
    const safe = await newSafe(9n * ONE);
    const online = twap().replace(" --offline true", "");
    for (const [line, said] of [
      [online, "--offline true"],
      [twap("max", { limit: "--min 4" }), "--min-price"],
      [twap("max", { limit: "--price-protection 1" }), "--min-price"],
      [twap("max", { name: "$order" }), "write $order!"],
    ])
      await expect(run(block(safe, line), true)).rejects.toThrow(said);
  }, 60000);

  it("is named with a `!`, which the editor says too", async () => {
    const said = async (line: string) =>
      (
        await evml
          .workspace()
          .getFullDiagnostics(`load safe\nload cow\n${block(WXDAI, line)}`)
      ).map(({ message }) => message);
    const live = "$order is live here";
    expect((await said(twap("max", { name: "$order" }))).join("\n")).toContain(
      live,
    );
    for (const line of [twap(), twap(3n * ONE, { name: "$order" })])
      expect((await said(line)).join("\n")).not.toContain(live);
  });

  it("takes a price for a fixed amount too, of a part rounded up", async () => {
    const safe = await newSafe(9n * ONE);
    const fixed = (limit: string) =>
      block(safe, twap(9n * ONE, { name: "$order", limit })).replace("!(", "(");
    const { planned } = await run(fixed(`--min-price ${PRICE}`), true);
    expect(decodeSchedule(plannedTwap(planned).params).minPartLimit).toBe(
      atLeast(3n * ONE),
    );
    const half = await run(fixed("--min-price 0.5"), true);
    expect(decodeSchedule(plannedTwap(half.planned).params).minPartLimit).toBe(
      2n,
    );
    await expect(run(fixed("--min-price 1 --min 4"), true)).rejects.toThrow(
      "Exactly one of --min, --min-price or --price-protection",
    );
  }, 60000);

  it("is a registered order inside sim:fork", async () => {
    const { boxes } = await run(
      `load sim
sim:fork --using anvil (
  sim:set-balance @me 100e18
  safe:new @me --salt ${salt++} -> ProxyCreation(address indexed,address) [$safe]
  send $safe --value 9e18
  ${block("$safe", twap("max", { token: ZERO_ADDRESS }))}
)`,
      true,
    );
    const box = boxes.findLast(({ title }) => title.startsWith("TWAP all"));
    expect(box).toMatchObject({ title: "TWAP all WXDAI → GNO", state: "done" });
    expect(box!.detail).toMatch(
      /Registered \(simulated.*Order 0x[0-9a-f]{64}/s,
    );
  }, 60000);
});
