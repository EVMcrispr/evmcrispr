import "../../setup";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  CANONICAL_DEPLOYMENT,
  encodeSafeDeployment,
  predictSafeAddress,
  safeFactoryAbi,
  safeInitializer,
} from "@evmcrispr/module-safe/transactions";
import { BindingsSpace, isTransactionAction, Num } from "@evmcrispr/sdk";
import { findDeclaredError } from "@evmcrispr/sdk/host";
import {
  getPublicClient,
  getTransports,
  getWalletClients,
} from "@evmcrispr/test-utils";
import {
  evml,
  expectDeclaredFailure,
  Interpreter,
} from "@evmcrispr/test-utils/evml";
import { HttpResponse, http } from "@evmcrispr/test-utils/msw/server";
import type { Address } from "viem";
import { gnosis } from "viem/chains";
import { decodeSchedule } from "../../../src/twap/cow";
import { protectedMinimum } from "../../../src/twap/preflight";
import { GNO, plannedTwap, WXDAI } from "../../fixtures";
import { COW_MOCK_BUY_AMOUNT, cowState } from "../../fixtures/msw-handlers";
import { server } from "../../setup";

describe("TWAP > creation preflight", () => {
  const client = getPublicClient();
  const wallet = getWalletClients()[8];
  // The Safe the orders are placed from; the wallet is its only owner.
  let safe: Address;
  const source = (opts: string) =>
    `cow:twap $order 12e18 ${WXDAI} to ${GNO} --parts 3 --every 3600 ${opts}`;
  const salt = BigInt(Date.now());
  /** Deploys the Safe again when a simulation reset the chain under it. */
  async function ensureSafe() {
    const deployment = CANONICAL_DEPLOYMENT;
    const initializer = safeInitializer(
      [wallet.account!.address],
      1n,
      deployment.fallbackHandler,
    );
    const bytecode = await client.readContract({
      address: deployment.proxyFactory,
      abi: safeFactoryAbi,
      functionName: "proxyCreationCode",
    });
    safe = predictSafeAddress(deployment, bytecode, initializer, salt);
    if ((await client.getCode({ address: safe }))?.length) return;
    const deploy = encodeSafeDeployment(deployment, initializer, salt);
    const hash = await wallet.sendTransaction({
      account: wallet.account!,
      chain: gnosis,
      to: deploy.to,
      data: deploy.data,
    });
    await client.waitForTransactionReceipt({ hash });
  }
  /** Runs the body from the Safe; a simulation, which cannot see the Safe,
   *  as it is (it refuses before the Safe is read). */
  async function run(body: string, execute = false) {
    await ensureSafe();
    const source = body.startsWith("load sim")
      ? body
      : `load safe\nsafe:execute ${safe} --allow-fallback-handler-to 0x2f55e8b20D0B9FEFA187AA7d00B6Cbe563605bF5 (\n${body}\n)`;
    const interpreter = new Interpreter(evml.registry, {
      account: wallet.account!.address,
      transports: getTransports(),
      follow: false,
    });
    interpreter.switchChainId(100);
    const actions = await interpreter.interpret(
      `load swaps\nload cow\n${source}`,
      execute
        ? async (action) => {
            if (!isTransactionAction(action))
              throw new Error("Unexpected off-chain action");
            const hash = await wallet.sendTransaction({
              account: wallet.account!,
              chain: gnosis,
              to: action.to,
              data: action.data,
              value: action.value,
              gas: 5_000_000n,
            });
            const receipt = await client.waitForTransactionReceipt({ hash });
            expect(receipt.status).toBe("success");
            return receipt;
          }
        : undefined,
    );
    return { interpreter, actions };
  }
  // The files share this process and its mock orderbook, so another one's
  // orders may still be in it. Reset here and not in `setup.ts`: a hook of
  // an imported module runs only for the first file that imports it.
  beforeEach(() => cowState.reset());
  afterEach(() => server.resetHandlers());

  it("freezes the quoted net limit and quotes the Safe with the selected recipient", async () => {
    const { actions } = await run(
      source(`--price-protection 0.01 --to ${GNO}`),
    );
    const ref = plannedTwap(actions);
    expect(decodeSchedule(ref.params).minPartLimit).toBe(
      protectedMinimum(COW_MOCK_BUY_AMOUNT, 1n),
    );
    expect(cowState.quoteRequests.at(-1)).toMatchObject({
      from: safe,
      receiver: GNO,
      sellAmountBeforeFee: "4000000000000000000",
      signingScheme: "eip1271",
      priceQuality: "verified",
    });
    expect(actions.every(isTransactionAction)).toBe(true);
    expect(cowState.orders).toEqual([]);
  }, 120000);

  it("permits a fixed minimum above today's quote and never silently makes it cheaper", async () => {
    const { actions } = await run(source("--min 300e18"));
    expect(decodeSchedule(plannedTwap(actions).params).minPartLimit).toBe(
      100n * 10n ** 18n,
    );
  }, 120000);

  it("rejects conflicting limits and requires explicit offline mode inside simulation", async () => {
    for (const [opts, error] of [
      ["", "Exactly one"],
      ["--min 1 --price-protection 1", "Exactly one"],
      ["--price-protection 1 --offline true", "requires --min"],
    ])
      await expect(run(source(opts))).rejects.toThrow(error);
    await expect(
      run(`load sim\nsim:fork --using anvil (\n${source("--min 1")}\n)`),
    ).rejects.toThrow("explicit --offline");
    expect(cowState.quoteRequests).toHaveLength(0);
  }, 120000);

  it("returns no actions when the live API rejects the token or rate limits the request", async () => {
    for (const status of [400, 429]) {
      server.use(
        http.post(
          "https://api.cow.fi/xdai/api/v1/quote",
          () => new HttpResponse(null, { status }),
        ),
      );
      await expect(run(source("--min 1"), true)).rejects.toThrow(
        `HTTP ${status}`,
      );
    }
  }, 120000);

  it("refuses a part below the network minimum with BelowMinimum", async () => {
    // 0.1 WXDAI per part is 0.1 USDC at the mocked native prices, below
    // Gnosis' 1 USDC minimum.
    const small = `cow:twap $order 3e17 ${WXDAI} to ${GNO} --parts 3 --every 3600 --min 1`;
    await expectDeclaredFailure(
      () => run(small),
      { name: "BelowMinimum", fields: { minimum: 1_000000 } },
      "a part worth 0.1 USDC",
      /1 USDC-equivalent minimum/,
    );
    // The field is what the script destructures, in USDC base units.
    const { interpreter } = await run(`${small} -?/> BelowMinimum [$minimum]`);
    expect(
      interpreter.bindingsManager.getBindingValue(
        "$minimum",
        BindingsSpace.USER,
      ),
    ).toEqual(Num.fromBigInt(1000000n));
  }, 120000);

  it("creates an order with parts below the minimum under --allow-small-parts, keeping the live quote", async () => {
    const small = `cow:twap $order 3e17 ${WXDAI} to ${GNO} --parts 3 --every 3600 --price-protection 0.01`;
    const { actions } = await run(`${small} --allow-small-parts true`);
    const schedule = decodeSchedule(plannedTwap(actions).params);
    expect(schedule.partSellAmount).toBe(10n ** 17n);
    expect(schedule.minPartLimit).toBe(
      protectedMinimum(COW_MOCK_BUY_AMOUNT, 1n),
    );
    expect(cowState.quoteRequests.at(-1)).toMatchObject({
      sellAmountBeforeFee: "100000000000000000",
      priceQuality: "verified",
    });
    // An explicit false is the default: the minimum still applies.
    await expectDeclaredFailure(
      () => run(`${small} --allow-small-parts false`),
      { name: "BelowMinimum", fields: { minimum: 1_000000 } },
      "a part worth 0.1 USDC",
      /1 USDC-equivalent minimum/,
    );
  }, 120000);

  it("refuses an order CoW declines to quote with NoQuote", async () => {
    server.use(
      http.post("https://api.cow.fi/xdai/api/v1/quote", () =>
        HttpResponse.json(
          {
            errorType: "UnsupportedToken",
            description: "token not supported",
          },
          { status: 400 },
        ),
      ),
    );
    await expectDeclaredFailure(
      () => run(source("--min 1")),
      { name: "NoQuote" },
      "a token CoW does not support",
      /UnsupportedToken/,
    );
    const { interpreter, actions } = await run(
      `${source("--min 1")} -?/> NoQuote $skipped`,
    );
    expect(actions).toEqual([]);
    expect(
      interpreter.bindingsManager.getBindingValue(
        "$skipped",
        BindingsSpace.USER,
      ),
    ).toBe(true);
  }, 120000);

  it("lets a failing quote service through a named capture", async () => {
    const captured = `${source("--min 1")} -?/> NoQuote -?/> BelowMinimum -?/> SameToken`;
    for (const [what, response] of [
      [
        "an upstream outage",
        () =>
          HttpResponse.json(
            { errorType: "InternalServerError", description: "boom" },
            { status: 500 },
          ),
      ],
      [
        "a malformed body",
        () => new HttpResponse("<html>gateway</html>", { status: 200 }),
      ],
      [
        "a quote CoW could not verify",
        () =>
          HttpResponse.json(
            { errorType: "QuoteNotVerified", description: "unverified" },
            { status: 400 },
          ),
      ],
    ] as const) {
      server.use(http.post("https://api.cow.fi/xdai/api/v1/quote", response));
      const thrown = await run(captured).then(
        () => new Error(`${what} was swallowed by the named captures`),
        (error: unknown) => error,
      );
      expect(findDeclaredError(thrown)).toBeUndefined();
      expect((thrown as Error).message).not.toContain("was swallowed");
    }
  }, 120000);
});
