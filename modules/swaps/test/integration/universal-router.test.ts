import "../setup";
import { afterAll, beforeAll, describe, it } from "bun:test";
import { expect, resetAnvil } from "@evmcrispr/test-utils";
import type { Address, PublicClient } from "viem";
import { createWalletClient, http, parseAbi, zeroAddress } from "viem";
import { mainnet } from "viem/chains";
import { anvilUrl } from "../../../../scripts/anvil-config";
import type Swaps from "../../src";
import { UNISWAP_V4 } from "../../src/addresses";
import type { Hop, SwapRoute } from "../../src/route/search";
import { buildUniversalSwap } from "../../src/route/universal";
import { resolveVia } from "../../src/route/via";
import type { SwapRequest } from "../../src/types";

/**
 * Hand-built routes through the Universal Router encoder, executed on a
 * mainnet fork: each run of one protocol hands what it delivers to the
 * next, the native currency changes form where two runs disagree, and the
 * whole input is spent with nothing left in the router.
 */

const WETH: Address = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const USDC: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const DAI: Address = "0x6B175474E89094C44Da98b954EedeAC495271d0F";
const WBTC: Address = "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599";
const ETH = zeroAddress;
const ROUTER = UNISWAP_V4[1].universalRouter;
const SWAPPER: Address = "0x5ec0000000000000000000000000000000005ec0";

const erc20 = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function approve(address, uint256) returns (bool)",
]);

const v2 = (tokenIn: Address, tokenOut: Address): Hop => ({
  protocol: "v2",
  source: "uniswap-v2",
  tokenIn,
  tokenOut,
  fee: 3000,
  tickSpacing: 0,
});
const v3 = (tokenIn: Address, tokenOut: Address, fee: number): Hop => ({
  protocol: "v3",
  source: "uniswap-v3",
  tokenIn,
  tokenOut,
  fee,
  tickSpacing: 0,
});
// The hookless 0.05% pools: ETH/USDC and USDC/WBTC.
const v4 = (tokenIn: Address, tokenOut: Address): Hop => ({
  protocol: "v4",
  source: "uniswap-v4",
  tokenIn,
  tokenOut,
  fee: 500,
  tickSpacing: 10,
});

const route = (hops: Hop[] | SwapRoute): SwapRoute =>
  Array.isArray(hops) ? { paths: [{ hops }] } : hops;

let client: PublicClient;
const wallet = createWalletClient({
  account: SWAPPER,
  chain: mainnet,
  transport: http(anvilUrl()),
});

const balance = (token: Address, owner: Address) =>
  token === ETH
    ? client.getBalance({ address: owner })
    : client.readContract({
        address: token,
        abi: erc20,
        functionName: "balanceOf",
        args: [owner],
      });

async function send(tx: { to: Address; data?: `0x${string}`; value?: bigint }) {
  const hash = await wallet.sendTransaction({
    ...tx,
    gas: 2_000_000n,
    // The fork keeps the shared anvil's chain id.
    chain: null,
  } as any);
  const receipt = await client.waitForTransactionReceipt({ hash });
  expect(receipt.status).to.eq("success");
  return receipt;
}

/** Run a swap through the encoder; what the swapper spent, what the
 *  recipient received, and what each intermediate left in the router. */
async function swap(
  hops: Hop[] | SwapRoute,
  req: Pick<SwapRequest, "tokenIn" | "tokenOut" | "amount" | "kind" | "limit">,
  intermediates: Address[] = [],
) {
  const full = {
    chainId: 1,
    from: SWAPPER,
    recipient: SWAPPER,
    deadline: 2n ** 40n,
    ...req,
  } as SwapRequest;
  const plan = buildUniversalSwap(ROUTER, route(hops), full, {} as Swaps);
  const routerBefore = await Promise.all(
    intermediates.map((t) => balance(t, ROUTER)),
  );
  const inBefore = await balance(req.tokenIn, SWAPPER);
  const outBefore = await balance(req.tokenOut, SWAPPER);

  let gas = 0n;
  if (plan.approvalTarget) {
    const r = await send({
      to: req.tokenIn,
      data: encodeApprove(
        plan.approvalTarget,
        (req.amount as bigint) + 10n ** 30n,
      ),
    });
    gas += r.gasUsed * r.effectiveGasPrice;
  }
  for (const action of plan.actions as any[]) {
    const r = await send({
      to: action.to,
      data: action.data,
      value: action.value,
    });
    gas += r.gasUsed * r.effectiveGasPrice;
  }

  const ethGas = (token: Address) => (token === ETH ? gas : 0n);
  const spent =
    inBefore - (await balance(req.tokenIn, SWAPPER)) - ethGas(req.tokenIn);
  const received =
    (await balance(req.tokenOut, SWAPPER)) - outBefore + ethGas(req.tokenOut);
  const routerAfter = await Promise.all(
    intermediates.map((t) => balance(t, ROUTER)),
  );
  return {
    spent,
    received,
    leftInRouter: routerAfter.map((after, i) => after - routerBefore[i]),
  };
}

function encodeApprove(spender: Address, amount: bigint) {
  return `0x095ea7b3${spender.slice(2).toLowerCase().padStart(64, "0")}${amount.toString(16).padStart(64, "0")}` as `0x${string}`;
}

describe("Swaps > Universal Router routes on a mainnet fork", () => {
  beforeAll(async () => {
    client = await resetAnvil(1);
    await client.request({
      method: "anvil_impersonateAccount" as any,
      params: [SWAPPER] as any,
    });
    await client.request({
      method: "anvil_setBalance" as any,
      params: [SWAPPER, "0x56BC75E2D63100000"] as any, // 100 ETH
    });
  }, 120_000);

  afterAll(async () => {
    await resetAnvil();
  }, 120_000);

  it("pays ETH into a V4 ETH pool, then runs V3 and V2 on what the router holds", async () => {
    const r = await swap(
      [v4(ETH, USDC), v3(USDC, WETH, 500), v2(WETH, DAI)],
      {
        tokenIn: ETH,
        tokenOut: DAI,
        amount: 10n ** 18n,
        kind: "exactIn",
        limit: 1n,
      },
      [USDC, WETH],
    );
    expect(r.spent).to.eq(10n ** 18n);
    expect(r.received > 0n).to.be.true;
    expect(r.leftInRouter).to.deep.eq([0n, 0n]);
  }, 60_000);

  it("pays the user's token into V3 through Permit2, then a V4 run spends the router's balance", async () => {
    const amount = 500n * 10n ** 18n;
    const r = await swap(
      [v3(DAI, USDC, 100), v4(USDC, WBTC)],
      { tokenIn: DAI, tokenOut: WBTC, amount, kind: "exactIn", limit: 1n },
      [USDC],
    );
    expect(r.spent).to.eq(amount);
    expect(r.received > 0n).to.be.true;
    expect(r.leftInRouter).to.deep.eq([0n]);
  }, 60_000);

  it("unwraps WETH between a V2 run and a V4 pool that takes ETH", async () => {
    const amount = 500n * 10n ** 18n;
    const r = await swap(
      [v2(DAI, WETH), v4(ETH, USDC)],
      { tokenIn: DAI, tokenOut: USDC, amount, kind: "exactIn", limit: 1n },
      [WETH, ETH],
    );
    expect(r.spent).to.eq(amount);
    expect(r.received > 0n).to.be.true;
    expect(r.leftInRouter).to.deep.eq([0n, 0n]);
  }, 60_000);

  it("wraps the ETH a V4 pool delivers for a V2 run that takes WETH", async () => {
    const amount = 100n * 10n ** 6n;
    const r = await swap(
      [v4(USDC, ETH), v2(WETH, DAI)],
      { tokenIn: USDC, tokenOut: DAI, amount, kind: "exactIn", limit: 1n },
      [WETH, ETH],
    );
    expect(r.spent).to.eq(amount);
    expect(r.received > 0n).to.be.true;
    expect(r.leftInRouter).to.deep.eq([0n, 0n]);
  }, 60_000);

  it("unwraps the WETH of the last run for a swap into ETH", async () => {
    const amount = 100n * 10n ** 18n;
    const r = await swap(
      [v3(DAI, USDC, 100), v3(USDC, WETH, 500)],
      { tokenIn: DAI, tokenOut: ETH, amount, kind: "exactIn", limit: 1n },
      [USDC, WETH],
    );
    expect(r.spent).to.eq(amount);
    expect(r.received > 0n).to.be.true;
    expect(r.leftInRouter).to.deep.eq([0n, 0n]);
  }, 60_000);

  it("holds the last run to the swap's minimum", async () => {
    const error = await swap([v3(DAI, USDC, 100), v4(USDC, WBTC)], {
      tokenIn: DAI,
      tokenOut: WBTC,
      amount: 10n * 10n ** 18n,
      kind: "exactIn",
      limit: 10n ** 8n, // a whole WBTC for 10 DAI
    }).then(
      () => undefined,
      (e) => e,
    );
    expect(error).to.not.be.undefined;
  }, 60_000);

  it("buys an exact amount over two V4 pools with ETH, returning what is left", async () => {
    const limit = 10n ** 18n;
    const r = await swap(
      [v4(ETH, USDC), v4(USDC, WBTC)],
      {
        tokenIn: ETH,
        tokenOut: WBTC,
        amount: 100_000n,
        kind: "exactOut",
        limit,
      },
      [ETH, USDC],
    );
    expect(r.received).to.eq(100_000n);
    expect(r.spent > 0n && r.spent < limit).to.be.true;
    expect(r.leftInRouter).to.deep.eq([0n, 0n]);
  }, 60_000);

  it("delivers the exact WETH requested when the V4 pool pays ETH", async () => {
    await swap([v4(ETH, USDC)], {
      tokenIn: ETH,
      tokenOut: USDC,
      amount: 10n ** 18n,
      kind: "exactIn",
      limit: 1n,
    });
    const amount = 10n ** 15n;
    const r = await swap(
      [v4(USDC, ETH)],
      {
        tokenIn: USDC,
        tokenOut: WETH,
        amount,
        kind: "exactOut",
        limit: 100_000_000n,
      },
      [ETH, WETH],
    );
    expect(r.received).to.eq(amount);
    expect(r.leftInRouter).to.deep.eq([0n, 0n]);
  }, 60_000);

  it("pays for exact output in WETH and refunds unused WETH when the V4 pool takes ETH", async () => {
    const limit = 10n ** 18n;
    await send({ to: WETH, value: limit });
    const amount = 10_000_000n;
    const r = await swap(
      [v4(ETH, USDC)],
      { tokenIn: WETH, tokenOut: USDC, amount, kind: "exactOut", limit },
      [ETH, WETH],
    );
    expect(r.received).to.eq(amount);
    expect(r.spent > 0n && r.spent < limit).to.be.true;
    expect(r.leftInRouter).to.deep.eq([0n, 0n]);
  }, 60_000);

  it("returns change as ETH and delivers ETH when the V4 pool trades WETH", async () => {
    const limit = 10n ** 18n;
    const amount = 10_000_000n;
    const r = await swap(
      [v4(WETH, USDC)],
      { tokenIn: ETH, tokenOut: USDC, amount, kind: "exactOut", limit },
      [ETH, WETH],
    );
    expect(r.received).to.eq(amount);
    expect(r.spent > 0n && r.spent < limit).to.be.true;
    expect(r.leftInRouter).to.deep.eq([0n, 0n]);
    const back = await swap(
      [v4(USDC, WETH)],
      {
        tokenIn: USDC,
        tokenOut: ETH,
        amount: r.spent / 2n,
        kind: "exactOut",
        limit: amount,
      },
      [ETH, WETH],
    );
    expect(back.received).to.eq(r.spent / 2n);
    expect(back.leftInRouter).to.deep.eq([0n, 0n]);
  }, 60_000);

  it("splits an input between two paths and sweeps what both deliver", async () => {
    // The DAI to sell.
    await swap([v4(ETH, USDC), v3(USDC, WETH, 500), v2(WETH, DAI)], {
      tokenIn: ETH,
      tokenOut: DAI,
      amount: 10n ** 18n,
      kind: "exactIn",
      limit: 1n,
    });
    const amount = 1000n * 10n ** 18n;
    const r = await swap(
      {
        paths: [
          { share: 1n, hops: [v3(DAI, USDC, 100), v4(USDC, WBTC)] },
          { share: 1n, hops: [v2(DAI, WETH), v3(WETH, WBTC, 500)] },
        ],
      },
      { tokenIn: DAI, tokenOut: WBTC, amount, kind: "exactIn", limit: 1n },
      [DAI, USDC, WETH, WBTC],
    );
    expect(r.spent).to.eq(amount);
    expect(r.received > 0n).to.be.true;
    expect(r.leftInRouter).to.deep.eq([0n, 0n, 0n, 0n]);
  }, 60_000);

  it("splits native ETH between a V4 ETH pool and a V3 WETH pool", async () => {
    const amount = 10n ** 18n;
    const r = await swap(
      {
        paths: [
          { share: 3n, hops: [v4(ETH, USDC)] },
          { share: 1n, hops: [v3(WETH, USDC, 500)] },
        ],
      },
      { tokenIn: ETH, tokenOut: USDC, amount, kind: "exactIn", limit: 1n },
      [ETH, WETH, USDC],
    );
    expect(r.spent).to.eq(amount);
    expect(r.received > 0n).to.be.true;
    expect(r.leftInRouter).to.deep.eq([0n, 0n, 0n]);
  }, 60_000);

  it("holds a split route to the swap's minimum, over what all paths deliver", async () => {
    const error = await swap(
      {
        paths: [
          { share: 1n, hops: [v4(ETH, USDC)] },
          { share: 1n, hops: [v3(WETH, USDC, 500)] },
        ],
      },
      {
        tokenIn: ETH,
        tokenOut: USDC,
        amount: 10n ** 16n,
        kind: "exactIn",
        limit: 10n ** 12n, // a million USDC for 0.01 ETH
      },
    ).then(
      () => undefined,
      (e) => e,
    );
    expect(error).to.not.be.undefined;
  }, 60_000);

  it("checks --via pools against the chain: a V3 pool by its factory, a V4 pool by its state", async () => {
    const module = { getClient: async () => client } as unknown as Swaps;
    const { paths } = await resolveVia(module, 1, ETH, WBTC, [
      [
        ["out", USDC],
        ["fee", 500n],
        ["tickSpacing", 10n],
      ],
      [
        ["out", WBTC],
        ["fee", 500n],
        ["tickSpacing", 10n],
      ],
    ]);
    expect(paths[0].hops.map((h) => h.tokenOut)).to.deep.eq([USDC, WBTC]);
    const v3Route = await resolveVia(module, 1, ETH, WBTC, [
      "0x4585FE77225b41b697C938B018E2Ac67Ac5a20c0",
    ]);
    expect(v3Route.paths[0].hops[0]).to.include({
      source: "uniswap-v3",
      tokenIn: WETH,
      fee: 500,
    });
    const error = await resolveVia(module, 1, ETH, USDC, [
      [
        ["out", USDC],
        ["fee", 4321n],
        ["tickSpacing", 7n],
      ],
    ]).then(
      () => undefined,
      (e) => e.message,
    );
    expect(error).to.contain("there is no V4 pool");
  }, 60_000);
});
