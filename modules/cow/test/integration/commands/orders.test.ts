import "../../setup";
import { afterEach, beforeAll, beforeEach, describe, it } from "bun:test";
import {
  type Action,
  type BatchedAction,
  BindingsSpace,
  isTransactionAction,
  isWalletAction,
} from "@evmcrispr/sdk";
import type { Entry } from "@evmcrispr/sdk/host";
import {
  expect,
  getPublicClient,
  getTransports,
  getWalletClients,
} from "@evmcrispr/test-utils";
import {
  boxListener,
  describeCommand,
  evml,
  Interpreter,
  progressOf,
} from "@evmcrispr/test-utils/evml";
import { HttpResponse, http } from "@evmcrispr/test-utils/msw/server";
import type { Address, Hex, WalletClient } from "viem";
import {
  concat,
  decodeFunctionData,
  encodeFunctionData,
  encodePacked,
  hashTypedData,
  keccak256,
  maxUint256,
  parseAbi,
  toFunctionSelector,
  toHex,
} from "viem";
import { gnosis } from "viem/chains";
import { followTiming } from "../../../../safe/src/utils/follow";
import {
  safeServiceHandlers,
  serviceState,
} from "../../../../safe/test/fixtures/msw-handlers";
import { cowOrderWatchTiming } from "../../../src/order/watch";
import { GNO, WXDAI, ZERO_ADDRESS } from "../../fixtures";
import {
  COW_MOCK_BUY_AMOUNT,
  COW_MOCK_FEE,
  cowState,
} from "../../fixtures/msw-handlers";
import { server } from "../../setup";

const VAULT_RELAYER = "0xC92E8bdf79f0507f65a392b0ab4667716BFE0110";
const SETTLEMENT = "0x9008D19f58AAbD9eD0D60971565AA8510560ab41";

const erc20Abi = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
]);

const settlementAbi = parseAbi([
  "function setPreSignature(bytes orderUid, bool signed)",
  "function preSignature(bytes orderUid) view returns (uint256)",
]);

const AMOUNT = 100n * 10n ** 18n;
const ETH_FLOW: Address = "0xbA3cB449bD2B4ADddBc894D8697F5170800EAdeC";
const ethFlowAbi = parseAbi([
  "struct EthFlowOrder { address buyToken; address receiver; uint256 sellAmount; uint256 buyAmount; bytes32 appData; uint256 feeAmount; uint32 validTo; bool partiallyFillable; int64 quoteId; }",
  "function createOrder(EthFlowOrder order) payable returns (bytes32)",
]);

/** The test wallet's WXDAI allowance to CoW's relayer. */
const relayerAllowance = (owner: Address) =>
  getPublicClient().readContract({
    address: WXDAI,
    abi: parseAbi([
      "function allowance(address,address) view returns (uint256)",
    ]),
    functionName: "allowance",
    args: [owner, VAULT_RELAYER],
  });

/** Sets the test wallet's WXDAI allowance to CoW's relayer (0 by default). */
async function revokeRelayer(owner: Address, amount = 0n) {
  const wallet = getWalletClients().find(
    (w) => w.account!.address.toLowerCase() === owner.toLowerCase(),
  )!;
  const hash = await wallet.sendTransaction({
    account: wallet.account!,
    chain: gnosis,
    to: WXDAI,
    data: encodeFunctionData({
      abi: erc20Abi,
      functionName: "approve",
      args: [VAULT_RELAYER, amount],
    }),
  });
  await getPublicClient().waitForTransactionReceipt({ hash });
}

/** Stands for a Safe: the Safe L2 v1.3.0 singleton on Gnosis. Pre-signing
 *  keys on the owner having code, and any contract owner is one. */
const CONTRACT_OWNER: Address = "0x3E5c63644E683549055b9Be8653de26E0B4CD36E";

/** The uid GPv2 gives an order: its EIP-712 digest, owner and validTo. */
function orderUid(order: any, owner: Address): Hex {
  const digest = hashTypedData({
    domain: {
      name: "Gnosis Protocol",
      version: "v2",
      chainId: 100,
      verifyingContract: SETTLEMENT,
    },
    types: {
      Order: [
        { name: "sellToken", type: "address" },
        { name: "buyToken", type: "address" },
        { name: "receiver", type: "address" },
        { name: "sellAmount", type: "uint256" },
        { name: "buyAmount", type: "uint256" },
        { name: "validTo", type: "uint32" },
        { name: "appData", type: "bytes32" },
        { name: "feeAmount", type: "uint256" },
        { name: "kind", type: "string" },
        { name: "partiallyFillable", type: "bool" },
        { name: "sellTokenBalance", type: "string" },
        { name: "buyTokenBalance", type: "string" },
      ],
    },
    primaryType: "Order",
    message: {
      ...order,
      sellAmount: BigInt(order.sellAmount),
      buyAmount: BigInt(order.buyAmount),
      feeAmount: BigInt(order.feeAmount),
    },
  });
  return concat([
    digest,
    encodePacked(["address", "uint32"], [owner, order.validTo]),
  ]);
}

/** An orderbook that answers each order with the uid GPv2 gives it. */
function answerTrueUids() {
  server.use(
    http.post("https://api.cow.fi/xdai/api/v1/orders", async ({ request }) => {
      const body = (await request.json()) as any;
      cowState.orders.push(body);
      return HttpResponse.json(orderUid(body, body.from), { status: 201 });
    }),
  );
}

describeCommand("sell (no wallet)", {
  describeName: "Cow > commands > sell (no wallet)",
  module: "cow",
  preamble: "load swaps\nload cow",
  errorCases: [
    {
      name: "should fail when no execution context is available",
      script: `cow:sell 100e18 ${WXDAI} to ${GNO} --min 1`,
      error: "require an execution context with wallet access",
    },
    {
      name: "should be rejected inside a batch",
      script: `batch (
  cow:sell 100e18 ${WXDAI} to ${GNO} --min 1 --async true
)`,
      error: "cannot run inside a batch",
    },
  ],
});

describe("Cow > commands > sell > with wallet", () => {
  let walletClient: WalletClient;

  beforeAll(() => {
    walletClient = getWalletClients()[0];
  });

  beforeEach(() => {
    cowState.reset();
    answerTrueUids();
  });
  afterEach(() => server.resetHandlers());

  /** Interpreter wired to a wallet that answers eth_signTypedData_v4,
   *  capturing the typed data the venue asked to sign. */
  function createRunner() {
    const account = walletClient.account!;
    const boxes = new Map<string, Entry>();
    const evm = new Interpreter(evml.registry, {
      account: account.address,
      transports: getTransports(),
      onEntry: boxListener((snapshot) => boxes.set(snapshot.id, snapshot)),
    });
    evm.switchChainId(gnosis.id);

    let typedData: any;
    const events: string[] = [];
    const actionCallback = async (action: Action) => {
      if (!isWalletAction(action) && (action as any).to) {
        // A host sends the transaction and answers once it is mined.
        const tx = action as { to: Address; data: Hex; value?: bigint };
        events.push(`send ${tx.data.slice(0, 10)}`);
        const hash = await walletClient.sendTransaction({
          account,
          chain: gnosis,
          to: tx.to,
          data: tx.data,
          value: tx.value,
        });
        const receipt = await getPublicClient().waitForTransactionReceipt({
          hash,
        });
        if (receipt.status !== "success")
          throw new Error(`reverted on the fork: ${tx.data.slice(0, 10)}`);
        return receipt;
      }
      if (isWalletAction(action) && action.method === "eth_signTypedData_v4") {
        events.push("sign");
        typedData = JSON.parse(action.params[1]);
        return walletClient.signTypedData({
          account,
          domain: typedData.domain,
          types: { Order: typedData.types.Order },
          primaryType: "Order",
          message: typedData.message,
        });
      }
      return undefined;
    };

    return {
      account,
      evm,
      actionCallback,
      events,
      getTypedData: () => typedData,
      boxes: () => [...boxes.values()],
    };
  }

  const sell = `cow:sell 100e18 ${WXDAI} to ${GNO}`;
  const buy = `cow:buy 1e18 ${GNO} from ${WXDAI}`;
  const overflow = 1n << 256n;
  for (const [command, label] of [
    [`${sell} --min -1`, "--min"],
    [`${sell} --min 0`, "--min"],
    [`${buy} --max ${overflow}`, "--max"],
    [`cow:sell ${overflow} ${WXDAI} to ${GNO} --min 1`, "<amount>"],
    [`${sell} --deadline -1`, "--deadline"],
    [`${sell} --min 1 --deadline 1`, "--deadline"],
    [`${buy} --max 1 --deadline 4294967296`, "--deadline"],
  ]) {
    it(`refuses ${command} before quoting or requesting approval`, async () => {
      const { evm } = createRunner();
      const prompts: Action[] = [];
      const message = await evm
        .interpret(`load cow\n${command}`, async (action) => {
          prompts.push(action);
          throw new Error("unexpected wallet prompt");
        })
        .then(
          () => "",
          (error: Error) => error.message,
        );
      expect(prompts).to.eql([]);
      expect(cowState.quoteRequests).to.eql([]);
      expect(cowState.orders).to.eql([]);
      expect(message).to.include(label);
    });
  }

  it("gives what the orderbook says was traded", async () => {
    cowOrderWatchTiming.every = 10;
    try {
      const { evm, actionCallback } = createRunner();
      await evm.interpret(
        `load cow
cow:sell 100e18 ${WXDAI} to ${GNO} --min 5e17 => [$order $spent $received]
set [$status [$sold $bought]] @cow:order($order)`,
        actionCallback,
      );
      const value = (name: string) =>
        String(evm.getBinding(name, BindingsSpace.USER));
      expect(value("$spent")).to.eq(String(AMOUNT));
      expect(value("$received")).to.eq(String(5n * 10n ** 17n));
      expect(value("$status")).to.eq("filled");
      expect(value("$bought")).to.eq(String(5n * 10n ** 17n));
    } finally {
      cowOrderWatchTiming.every = 15_000;
    }
  });

  it("stops the script when nobody fills it in time, unless the line captures it", async () => {
    cowOrderWatchTiming.every = 10;
    server.use(
      http.get("https://api.cow.fi/xdai/api/v1/orders/:uid", () =>
        HttpResponse.json({
          status: "expired",
          executedSellAmount: "0",
          executedBuyAmount: "0",
        }),
      ),
    );
    const order = `load cow\ncow:sell 100e18 ${WXDAI} to ${GNO} --min 5e17`;
    try {
      const stopped = createRunner();
      const message = await stopped.evm
        .interpret(`${order}\nset $after 1`, stopped.actionCallback)
        .then(
          () => "",
          (e: Error) => e.message,
        );
      expect(message).to.match(/expired/i);
      const captured = createRunner();
      await captured.evm.interpret(
        `${order} =?!> Expired $expired`,
        captured.actionCallback,
      );
      expect(
        String(captured.evm.getBinding("$expired", BindingsSpace.USER)),
      ).to.eq("true");
    } finally {
      cowOrderWatchTiming.every = 15_000;
    }
  });

  it("refuses to follow another order after a wallet signature", async () => {
    server.resetHandlers(); // The shared mock always returns an unrelated uid.
    const { evm, actionCallback } = createRunner();
    const error = await evm
      .interpret(
        `load cow\ncow:sell 100e18 ${WXDAI} to ${GNO} --min 5e17 --allowance keep`,
        actionCallback,
      )
      .then(
        () => "",
        (e: Error) => e.message,
      );
    expect(cowState.orders).to.have.length(1);
    expect(error).to.include("is not the uid of the order");
  });

  for (const delay of ["approval", "signature"]) {
    it(`stops when the deadline expires during the ${delay}`, async () => {
      const { evm, actionCallback, events, account } = createRunner();
      const client = getPublicClient();
      await revokeRelayer(
        account.address,
        delay === "approval" ? 0n : maxUint256,
      );
      const deadline = (await client.getBlock()).timestamp + 120n;
      const error = await evm
        .interpret(
          `load cow\n${sell} --min 5e17 --deadline ${deadline}`,
          async (action) => {
            const result = await actionCallback(action);
            if (events.length === 1) {
              await client.request({
                method: "evm_setNextBlockTimestamp" as any,
                params: [Number(deadline + 1n)] as any,
              });
              await client.request({ method: "evm_mine" as any });
            }
            return result;
          },
        )
        .then(
          () => "",
          (e: Error) => e.message,
        );
      expect(events).to.eql(
        delay === "approval" ? ["send 0x095ea7b3"] : ["sign"],
      );
      expect(cowState.orders).to.have.length(0);
      expect(error).to.include("deadline");
    });
  }

  it("checks the first quote before using its output to set the minimum", async () => {
    server.use(
      http.post(
        "https://api.cow.fi/xdai/api/v1/quote",
        () =>
          HttpResponse.json({
            quote: {
              sellToken: GNO,
              buyToken: GNO,
              sellAmount: "1",
              feeAmount: "0",
              buyAmount: "2",
            },
          }),
        { once: true },
      ),
    );
    const { evm, actionCallback, events } = createRunner();
    const error = await evm
      .interpret(
        `load cow\ncow:sell 100e18 ${WXDAI} to ${GNO} --allowance keep`,
        actionCallback,
      )
      .then(
        () => "",
        (e: Error) => e.message,
      );
    expect(error).to.include("quoted a sell token");
    expect(events).to.eql([]);
    expect(cowState.orders).to.have.length(0);
  });

  it("preserves the full signed int64 quote id in an EthFlow order", async () => {
    server.use(
      http.post(
        "https://api.cow.fi/xdai/api/v1/quote",
        () =>
          new HttpResponse(
            JSON.stringify({
              quote: {
                sellToken: WXDAI,
                buyToken: GNO,
                sellAmount: "1000000000000000000",
                feeAmount: "0",
                buyAmount: "600000000000000000",
                kind: "sell",
                appData: `0x${"00".repeat(32)}`,
              },
              id: "large",
            }).replace('"large"', "9007199254740993"),
            { headers: { "Content-Type": "application/json" } },
          ),
      ),
    );
    const { evm } = createRunner();
    const actions = await evm.interpret(
      `load cow\ncow:sell 1e18 ${ZERO_ADDRESS} to ${GNO} --min 5e17`,
    );
    const { args } = decodeFunctionData({
      abi: ethFlowAbi,
      data: (actions[0] as { data: Hex }).data,
    });
    expect(args[0].quoteId).to.eq(9007199254740993n);
  });

  it("sends the relayer approval and waits for it before signing and posting the order", async () => {
    const { account, evm, actionCallback, events, getTypedData } =
      createRunner();
    await revokeRelayer(account.address);
    let postedAfter: string[] = [];
    server.use(
      http.post(
        "https://api.cow.fi/xdai/api/v1/orders",
        async ({ request }) => {
          postedAfter = [...events];
          const body = (await request.json()) as any;
          cowState.orders.push(body);
          return HttpResponse.json(orderUid(body, body.from), { status: 201 });
        },
      ),
    );

    const actions = await evm.interpret(
      `load swaps\nload cow
cow:sell 100e18 ${WXDAI} to ${GNO} --min 5e17`,
      actionCallback,
    );
    server.resetHandlers();

    // CoW checks the relayer's allowance when the order is posted, so the
    // approval is mined first and nothing is left to send afterwards.
    expect(actions).to.have.length(0);
    expect(events).to.eql([
      `send ${toFunctionSelector("approve(address,uint256)")}`,
      "sign",
    ]);
    expect(postedAfter).to.eql(events);
    expect(await relayerAllowance(account.address)).to.eq(AMOUNT);
    expect(cowState.quoteRequests[0].signingScheme).to.eq("eip712");
    expect(cowState.quoteRequests[0]).not.to.have.property("priceQuality");
    expect(cowState.quoteRequests[0]).not.to.have.property("onchainOrder");

    const typedData = getTypedData();
    expect(typedData.domain).to.eql({
      name: "Gnosis Protocol",
      version: "v2",
      chainId: 100,
      verifyingContract: SETTLEMENT,
    });
    expect(typedData.message.kind).to.eq("sell");
    expect(typedData.message.sellAmount).to.eq(AMOUNT.toString());
    expect(typedData.message.buyAmount).to.eq((5n * 10n ** 17n).toString());
    expect(typedData.message.feeAmount).to.eq("0");

    expect(cowState.orders).to.have.length(1);
    const order = cowState.orders[0];
    expect(order.kind).to.eq("sell");
    expect(order.sellAmount).to.eq(AMOUNT.toString());
    expect(order.buyAmount).to.eq((5n * 10n ** 17n).toString());
    expect(order.feeAmount).to.eq("0");
    expect(order.signingScheme).to.eq("eip712");
    expect(order.from.toLowerCase()).to.eq(account.address.toLowerCase());
    expect(order.signature).to.match(/^0x[0-9a-f]{130}$/);
  });

  it("follows the order in a box until the orderbook reports it filled", async () => {
    await revokeRelayer(walletClient.account!.address);
    cowOrderWatchTiming.every = 10;
    const statuses = ["open", "fulfilled"];
    server.use(
      http.get("https://api.cow.fi/xdai/api/v1/orders/:uid", () => {
        const status = statuses.shift() ?? "fulfilled";
        return HttpResponse.json({
          status,
          executedSellAmount: status === "fulfilled" ? AMOUNT.toString() : "0",
          executedBuyAmount:
            status === "fulfilled" ? (6n * 10n ** 17n).toString() : "0",
        });
      }),
    );
    const { evm, actionCallback, boxes } = createRunner();
    try {
      await evm.interpret(
        `load swaps\nload cow
cow:sell 100e18 ${WXDAI} to ${GNO} --min 5e17`,
        actionCallback,
      );
    } finally {
      server.resetHandlers();
      cowOrderWatchTiming.every = 15_000;
    }

    // The approval is the first step of the order's own box.
    expect(boxes()).to.have.length(1);
    const [box] = boxes();
    expect(box?.title).to.eq("CoWSwap 100 WXDAI → GNO");
    expect(progressOf(box!)).to.eql([2, 2]);
    expect(box?.history?.[0]).to.match(/waiting for wallet/i);
    expect(box?.links?.["CoW Explorer"]).to.include(
      "explorer.cow.fi/gc/orders/",
    );
    expect(box?.history).to.include("Open, waiting for a solver");
    expect(box?.state).to.eq("done");
    expect(box?.detail).to.eq("Filled: 100 WXDAI → 0.6 GNO (166.67 WXDAI/GNO)");
  });

  it("derives the minimum output from the quote when no --min is given", async () => {
    const { evm, actionCallback } = createRunner();

    await evm.interpret(
      `load swaps\nload cow
cow:sell 100e18 ${WXDAI} to ${GNO}`,
      actionCallback,
    );

    const order = cowState.orders[0];
    expect(order.buyAmount).to.eq(
      ((COW_MOCK_BUY_AMOUNT * 9950n) / 10000n).toString(),
    );
  });

  it("preserves slippage just below half a basis point through the signed order", async () => {
    const { evm, actionCallback } = createRunner();
    await evm.interpret(
      `load cow\ncow:sell 100e18 ${WXDAI} to ${GNO} --slippage 0.0049999999999999999999`,
      actionCallback,
    );
    expect(cowState.orders[0].buyAmount).to.eq(COW_MOCK_BUY_AMOUNT.toString());
  });

  it("posts at once when the relayer's allowance is unlimited", async () => {
    const { account, evm, actionCallback, events } = createRunner();
    await revokeRelayer(account.address, maxUint256);

    await evm.interpret(
      `load swaps\nload cow
cow:sell 100e18 ${WXDAI} to ${GNO} --min 5e17`,
      actionCallback,
    );

    expect(events).to.eql(["sign"]);
    expect(cowState.orders).to.have.length(1);
  });

  it("sells the native token through EthFlow: one createOrder carrying it, nothing signed or posted", async () => {
    const { account, evm, actionCallback, events } = createRunner();

    const actions = await evm.interpret(
      `load swaps\nload cow
cow:sell 1e18 ${ZERO_ADDRESS} to ${GNO} --min 5e17`,
      actionCallback,
    );

    // The run sends the createOrder call itself (on the fork): nothing is
    // approved, signed or posted.
    expect(events).to.eql([
      `send ${toFunctionSelector("createOrder((address,address,uint256,uint256,bytes32,uint256,uint32,bool,int64))")}`,
    ]);
    expect(cowState.orders).to.have.length(0);
    const quote = cowState.quoteRequests[0];
    expect(quote.sellToken).to.eq(WXDAI);
    expect(quote.from.toLowerCase()).to.eq(account.address.toLowerCase());
    expect(quote.signingScheme).to.eq("eip1271");
    expect(quote.onchainOrder).to.eq(true);

    expect(actions).to.have.length(1);
    const create = actions[0] as { to: Address; data: Hex; value: bigint };
    expect(create.to).to.eq(ETH_FLOW);
    expect(create.value).to.eq(10n ** 18n);
    const { functionName, args } = decodeFunctionData({
      abi: ethFlowAbi,
      data: create.data,
    });
    expect(functionName).to.eq("createOrder");
    expect(args[0]).to.include({
      buyToken: GNO,
      sellAmount: 10n ** 18n,
      buyAmount: 5n * 10n ** 17n,
      feeAmount: 0n,
      partiallyFillable: false,
    });
    expect(args[0].receiver.toLowerCase()).to.eq(account.address.toLowerCase());
  });

  it("refuses to pay a buy order with the native token", async () => {
    const { evm, actionCallback } = createRunner();
    const error = await evm
      .interpret(
        `load swaps\nload cow
cow:buy 1e18 ${GNO} from ${ZERO_ADDRESS} --max 2e18`,
        actionCallback,
      )
      .then(
        () => undefined,
        (e: Error) => e,
      );
    expect(error?.message).to.contain("cow:buy pays with an ERC-20");
  });

  it("places buy orders for exact-output swaps capped by --max", async () => {
    const { evm, actionCallback } = createRunner();
    await revokeRelayer(walletClient.account!.address);

    const actions = await evm.interpret(
      `load swaps\nload cow
cow:buy 1e18 ${GNO} from ${WXDAI} --max 150e18`,
      actionCallback,
    );

    expect(actions).to.have.length(0);
    expect(await relayerAllowance(walletClient.account!.address)).to.eq(
      150n * 10n ** 18n,
    );

    const order = cowState.orders[0];
    expect(order.kind).to.eq("buy");
    expect(order.buyAmount).to.eq((10n ** 18n).toString());
    expect(order.sellAmount).to.eq((150n * 10n ** 18n).toString());
    expect(order.feeAmount).to.eq("0");
    expect(cowState.quoteRequests[0].buyAmountAfterFee).to.eq(
      (10n ** 18n).toString(),
    );
    // The mocked fee is nonzero, proving it was folded out of the order.
    expect(COW_MOCK_FEE > 0n).to.be.true;
  });
});

describe("Cow > commands > sell > from a contract", () => {
  let walletClient: WalletClient;

  beforeAll(() => {
    walletClient = getWalletClients()[0];
  });

  beforeEach(() => cowState.reset());
  afterEach(() => server.resetHandlers());

  /** The block a Safe opens: calls are sent from the contract, the
   *  connected wallet stays an owner that cannot sign for it. */
  function contractRunner() {
    const evm = new Interpreter(evml.registry, {
      account: walletClient.account!.address,
      sender: CONTRACT_OWNER,
      transports: getTransports(),
    });
    evm.switchChainId(gnosis.id);
    const walletRequests: Action[] = [];
    const actionCallback = async (action: Action) => {
      if (isWalletAction(action)) walletRequests.push(action);
      return undefined;
    };
    return { evm, actionCallback, walletRequests };
  }

  it("pre-signs the order on-chain inside a batch, with nothing signed off-chain", async () => {
    answerTrueUids();
    const { evm, actionCallback, walletRequests } = contractRunner();

    const actions = await evm.interpret(
      `load swaps\nload cow
batch (
  cow:sell 100e18 ${WXDAI} to ${GNO} --min 5e17 --async true
)`,
      actionCallback,
    );

    expect(walletRequests).to.have.length(0);
    expect(cowState.quoteRequests[0].signingScheme).to.eq("presign");
    expect(cowState.quoteRequests[0].from).to.eq(CONTRACT_OWNER);

    expect(cowState.orders).to.have.length(1);
    const order = cowState.orders[0];
    expect(order.signingScheme).to.eq("presign");
    expect(order.from).to.eq(CONTRACT_OWNER);
    expect(order.receiver).to.eq(CONTRACT_OWNER);
    expect(order.signature.toLowerCase()).to.eq(CONTRACT_OWNER.toLowerCase());

    // The contract approves the relayer, then pre-signs the uid of the
    // order it placed, in the one batch it sends: the order is only valid
    // once both have run.
    expect(actions).to.have.length(1);
    const batched = actions[0] as BatchedAction;
    expect(batched.from).to.eq(CONTRACT_OWNER);
    const calls = batched.actions;
    expect(calls).to.have.length(2);
    expect(calls[0].to).to.eq(WXDAI);
    expect(
      decodeFunctionData({ abi: erc20Abi, data: calls[0].data as Hex }).args,
    ).to.eql([VAULT_RELAYER, AMOUNT]);
    expect(calls[1].to).to.eq(SETTLEMENT);
    const presign = decodeFunctionData({
      abi: settlementAbi,
      data: calls[1].data as Hex,
    });
    expect(presign.functionName).to.eq("setPreSignature");
    expect(presign.args).to.eql([orderUid(order, CONTRACT_OWNER), true]);
  });

  it("approves for every order that is still open", async () => {
    const { evm } = contractRunner();
    const order = (amount: number, extra = "") =>
      `  cow:sell ${amount}e18 ${WXDAI} to ${GNO} --min 5e17 ${extra} --async true`;
    const approved = async (...lines: string[]) =>
      (
        (await evm.interpret(
          ["load cow", "batch (", ...lines, ")"].join("\n"),
        )) as BatchedAction[]
      )[0].actions
        .filter(({ to }) => to === WXDAI)
        .map(
          ({ data }) =>
            decodeFunctionData({ abi: erc20Abi, data: data! }).args[1] /
            10n ** 18n,
        );
    const exact = "--allowance exact";
    const keep = "--allowance keep";
    // Each adds its own, or sets one that is enough for all of them.
    expect(await approved(order(100), order(200))).to.eql([100n, 300n]);
    expect(await approved(order(100, exact), order(200, exact))).to.eql([
      100n,
      300n,
    ]);
    expect(await approved(order(100, keep), order(200))).to.eql([200n]);
    expect(await approved(order(100, keep), order(200, exact))).to.eql([300n]);
    expect(await approved(order(200), order(100, keep))).to.eql([200n]);
  });

  it("keeps a contract order local when a host simulates outside a fork", async () => {
    answerTrueUids();
    const { evm } = contractRunner();
    const actions = await evm.interpret(
      `load cow\ncow:sell 100e18 ${WXDAI} to ${GNO} --min 5e17 --async true`,
      undefined,
      { simulation: true },
    );
    expect(cowState.orders).to.have.length(0);
    expect(actions.length).to.be.greaterThan(0);
  });

  it("does not post a contract order while preparing a batch in a dry run", async () => {
    answerTrueUids();
    const { evm } = contractRunner();
    const actions = await evm.interpret(
      `load cow\nbatch (\n cow:sell 100e18 ${WXDAI} to ${GNO} --min 5e17 --async true\n)`,
    );
    expect(cowState.orders).to.have.length(0);
    expect((actions[0] as BatchedAction).actions.at(-1)?.to).to.eq(SETTLEMENT);
  });

  it("sells the native token through EthFlow, in the contract's own call", async () => {
    const { evm, actionCallback } = contractRunner();

    const actions = await evm.interpret(
      `load swaps\nload cow
batch (
  cow:sell 1e18 ${ZERO_ADDRESS} to ${GNO} --min 5e17 --async true
)`,
      actionCallback,
    );

    expect(cowState.orders).to.have.length(0);
    expect(cowState.quoteRequests[0].from).to.eq(CONTRACT_OWNER);
    const calls = (actions[0] as BatchedAction).actions;
    expect(calls).to.have.length(1);
    expect(calls[0].to).to.eq(ETH_FLOW);
    expect(calls[0].value).to.eq(10n ** 18n);
    const { args } = decodeFunctionData({
      abi: ethFlowAbi,
      data: calls[0].data as Hex,
    });
    expect(args[0].receiver).to.eq(CONTRACT_OWNER);
  });

  it("refuses a uid from the orderbook that is not the order's own", async () => {
    // The shared mock answers every order with the same made-up uid.
    const { evm, actionCallback } = contractRunner();

    const error = await evm
      .interpret(
        `load swaps\nload cow
batch (
  cow:sell 100e18 ${WXDAI} to ${GNO} --min 5e17 --async true
)`,
        actionCallback,
      )
      .then(
        () => undefined,
        (e: Error) => e,
      );
    expect(error?.message).to.contain("is not the uid of the order");
  });
});

describe("Cow > commands > sell > inside safe:execute", () => {
  it("the Safe approves the relayer and pre-signs the order on-chain", async () => {
    server.use(
      http.post(
        "https://api.cow.fi/xdai/api/v1/orders",
        async ({ request }) => {
          const body = (await request.json()) as any;
          cowState.orders.push(body);
          return HttpResponse.json(orderUid(body, body.from), { status: 201 });
        },
      ),
    );
    cowState.reset();
    const client = getPublicClient();
    const wallet = getWalletClients()[0];
    const owner = wallet.account!.address;
    const logs: string[] = [];
    const interpreter = () => {
      const evm = new Interpreter(evml.registry, {
        account: owner,
        transports: getTransports(),
        onLog: (message: string) => logs.push(message),
      });
      evm.switchChainId(gnosis.id);
      return evm;
    };
    const walletRequests: Action[] = [];
    const actionCallback = async (action: Action) => {
      if (isTransactionAction(action)) {
        const hash = await wallet.sendTransaction({
          account: wallet.account!,
          chain: gnosis,
          to: action.to,
          data: action.data,
          value: action.value,
          gas: 2_000_000n,
        });
        return client.waitForTransactionReceipt({ hash });
      }
      walletRequests.push(action);
      throw new Error(`unexpected request: ${JSON.stringify(action)}`);
    };

    try {
      await interpreter().interpret(
        `load safe\nsafe:new ${owner} --salt ${Date.now()}`,
        actionCallback,
      );
      const safe = logs
        .map((l) => /Deploying new Safe at (0x[0-9a-fA-F]{40})/.exec(l)?.[1])
        .find(Boolean) as Address;
      expect(safe).to.be.a("string");

      await interpreter().interpret(
        `load safe
load swaps\nload cow
safe:execute ${safe} (
  set $quote @cow:quote(100e18 ${WXDAI} ${GNO})
  cow:sell 100e18 ${WXDAI} to ${GNO} --min 5e17 --async true
)`,
        actionCallback,
      );

      expect(walletRequests).to.have.length(0);
      // Both quoted for the Safe, not for the wallet that runs the script.
      expect(cowState.quoteRequests[0].from).to.eq(safe);
      expect(new Set(cowState.quoteRequests.map((q) => q.from)).size).to.eq(1);
      const order = cowState.orders[0];
      expect(order.signingScheme).to.eq("presign");
      expect(order.from).to.eq(safe);
      // GPv2Settlement only takes a pre-signature from the order's owner.
      expect(
        await client.readContract({
          address: SETTLEMENT,
          abi: settlementAbi,
          functionName: "preSignature",
          args: [orderUid(order, safe)],
        }),
      ).to.eq(BigInt(keccak256(toHex("GPv2Signing.Scheme.PreSign"))));
      expect(
        await client.readContract({
          address: WXDAI,
          abi: parseAbi([
            "function allowance(address,address) view returns (uint256)",
          ]),
          functionName: "allowance",
          args: [safe, VAULT_RELAYER],
        }),
      ).to.eq(AMOUNT);
    } finally {
      server.resetHandlers();
    }
  });
});

describe("Cow > commands > sell > inside sim:fork", () => {
  beforeEach(() => cowState.reset());

  /** Runs a script and records any request for an off-chain signature. */
  async function simulate(script: string) {
    const wallet = getWalletClients()[0];
    const boxes = new Map<string, Entry>();
    const evm = new Interpreter(evml.registry, {
      account: wallet.account!.address,
      transports: getTransports(),
      onEntry: boxListener((snapshot) => boxes.set(snapshot.id, snapshot)),
    });
    evm.switchChainId(gnosis.id);
    const walletRequests: Action[] = [];
    await evm.interpret(script, async (action: Action) => {
      if (isWalletAction(action)) walletRequests.push(action);
      return undefined;
    });
    return { walletRequests, boxes: [...boxes.values()] };
  }

  it("fills an account's order at its limit on the fork, posting nothing", async () => {
    const { walletRequests, boxes } = await simulate(`load sim
load swaps\nload cow
sim:fork --using anvil (
  sim:set-balance @me 1000e18
  swaps:wrap 200e18
  set $gno @balance(${GNO} @me)
  set $wxdai @balance(${WXDAI} @me)
  cow:sell 100e18 ${WXDAI} to ${GNO} --min 5e17 => [$order $spent $received]
  sim:expect @bool($spent == 100e18)
  sim:expect @bool($received == 5e17)
  sim:expect @bool(@balance(${GNO} @me) == @num($gno + 5e17))
  sim:expect @bool(@balance(${WXDAI} @me) == @num($wxdai - 100e18))
)`);

    expect(walletRequests).to.have.length(0);
    expect(cowState.orders).to.have.length(0);
    expect(cowState.quoteRequests).to.have.length(1);
    const box = boxes.findLast((b) => b.title.startsWith("CoWSwap"));
    expect(box?.title).to.eq("CoWSwap 100 WXDAI → GNO");
    expect(box?.state).to.eq("done");
    expect(box?.detail).to.eq(
      "Filled: 100 WXDAI → 0.5 GNO (200 WXDAI/GNO) (simulated)",
    );
  });

  it("fills an account's native sell through EthFlow on the fork", async () => {
    const { walletRequests, boxes } = await simulate(`load sim
load swaps\nload cow
sim:fork --using anvil (
  sim:set-balance @me 10e18
  set $gno @balance(${GNO} @me)
  cow:sell 1e18 ${ZERO_ADDRESS} to ${GNO} --min 5e17
  sim:expect @bool(@balance(${GNO} @me) == @num($gno + 5e17))
)`);

    expect(walletRequests).to.have.length(0);
    expect(cowState.orders).to.have.length(0);
    const box = boxes.findLast((b) => b.title.startsWith("CoWSwap"));
    expect(box?.title).to.eq("CoWSwap 1 XDAI → GNO");
    expect(box?.state).to.eq("done");
  });

  it("fills a Safe's order once the Safe has pre-signed it on the fork", async () => {
    const { walletRequests, boxes } = await simulate(`load sim
load swaps\nload cow
load safe
sim:fork --using anvil (
  sim:set-balance @me 1000e18
  swaps:wrap 200e18
  set $salt ${Date.now()}
  set $safe @safe:address(@me $salt)
  safe:new @me --salt $salt
  exec ${WXDAI} "transfer(address,uint256)" $safe 100e18
  set $gno @balance(${GNO} $safe)
  safe:execute $safe (
    cow:sell 100e18 ${WXDAI} to ${GNO} --min 5e17 --async true => [$order]
  )
  wait for $order
  sim:expect @bool(@balance(${GNO} $safe) == @num($gno + 5e17))
  sim:expect @bool(@balance(${WXDAI} $safe) == 0)
)`);

    expect(cowState.orders).to.have.length(0);
    expect(
      walletRequests.filter(
        (a) => isWalletAction(a) && a.method === "eth_signTypedData_v4",
      ),
    ).to.have.length(0);
    const box = boxes.findLast((b) => b.title.startsWith("CoWSwap"));
    expect(box?.state).to.eq("done");
    expect(box?.detail).to.eq(
      "Filled: 100 WXDAI → 0.5 GNO (200 WXDAI/GNO) (simulated)",
    );
  });

  it("leaves no room for an order that was already filled on the fork", async () => {
    await simulate(`load sim
load swaps\nload cow
load safe
sim:fork --using anvil (
  sim:set-balance @me 1000e18
  swaps:wrap 300e18
  set $salt ${Date.now() + 1}
  set $safe @safe:address(@me $salt)
  safe:new @me --salt $salt
  exec ${WXDAI} "transfer(address,uint256)" $safe 300e18
  safe:execute $safe (
    cow:sell 100e18 ${WXDAI} to ${GNO} --min 5e17 --async true => [$order]
  )
  wait for $order
  safe:execute $safe (
    cow:sell 200e18 ${WXDAI} to ${GNO} --min 5e17 --async true => [$order]
  )
  wait for $order
  sim:expect @bool(@get(${WXDAI} "allowance(address,address)(uint256)" $safe ${VAULT_RELAYER}) == 0)
)`);
  });

  it("fills a Safe's native sell through EthFlow on the fork", async () => {
    const { boxes } = await simulate(`load sim
load swaps\nload cow
load safe
sim:fork --using anvil (
  set $salt ${Date.now()}
  set $safe @safe:address(@me $salt)
  safe:new @me --salt $salt
  sim:set-balance $safe 100e18
  set $gno @balance(${GNO} $safe)
  safe:execute $safe (
    cow:sell 100e18 ${ZERO_ADDRESS} to ${GNO} --min 5e17 --async true => [$order]
  )
  wait for $order
  sim:expect @bool(@balance(${GNO} $safe) == @num($gno + 5e17))
  sim:expect @bool(@balance(${ZERO_ADDRESS} $safe) == 0)
  sim:expect @bool(@balance(${WXDAI} $safe) == 0)
)`);

    const box = boxes.findLast((b) => b.title.startsWith("CoWSwap"));
    expect(box?.state).to.eq("done");
  });

  /** 1000 xDAI, 200 of them wrapped, and `lines` after that. */
  const fork = (...lines: string[]) =>
    simulate(
      [
        "load sim",
        "load swaps",
        "load cow",
        "sim:fork --using anvil (",
        "  sim:set-balance @me 1000e18",
        "  swaps:wrap 200e18",
        `  set $gno @balance(${GNO} @me)`,
        `  set $wxdai @balance(${WXDAI} @me)`,
        ...lines.map((line) => `  ${line}`),
        ")",
      ].join("\n"),
    );
  const SELL = `cow:sell 100e18 ${WXDAI} to ${GNO} --min 5e17`;
  const BUY = `cow:buy 1e18 ${GNO} from ${WXDAI} --max 150e18`;
  /** Left open, for the script to say what becomes of them. */
  const OPEN_SELL = `${SELL} --async true => [$order]`;
  const OPEN_BUY = `${BUY} --async true => [$order]`;
  const failure = (run: Promise<unknown>) =>
    run.then(
      () => undefined,
      (err: Error) => err.message,
    );

  it("fills an order before the script goes on, and says what it gave", async () => {
    const { boxes } = await fork(
      `${SELL} => [$order $spent $received]`,
      "sim:expect @bool($spent == 100e18)",
      "sim:expect @bool($received == 5e17)",
      `sim:expect @bool(@balance(${GNO} @me) == @num($gno + 5e17))`,
    );
    await fork(`${BUY} => [_ _ $bought]`, "sim:expect @bool($bought == 1e18)");
    const orders = boxes.filter((b) => b.title.startsWith("CoWSwap"));
    expect(orders).to.have.length(1);
    expect(orders.every((b) => b.state === "done")).to.be.true;
  });

  it("does not wait for an order that is valid for long", async () => {
    const long = `${SELL} --deadline @date(now +2h)`;
    await fork(`${long} --async true`);
    expect(await failure(fork(long))).to.contain("--async true");
  });

  it("leaves an order open until something is made of it", async () => {
    const { boxes } = await fork(
      OPEN_SELL,
      `sim:expect @bool(@balance(${GNO} @me) == $gno)`,
      `sim:expect @bool(@balance(${WXDAI} @me) == $wxdai)`,
    );
    const box = boxes.find((b) => b.title.startsWith("CoWSwap"));
    expect(box?.detail).to.eq("Open, waiting for a solver (simulated)");
    expect(boxes[0].detail).to.contain(
      "Still pending: CoWSwap 100 WXDAI → GNO",
    );
  });

  it("fills a sell for more than its limit, once", async () => {
    await fork(
      OPEN_SELL,
      "sim:trigger $order fill --received 6e17",
      `sim:expect @bool(@balance(${GNO} @me) == @num($gno + 6e17))`,
      "wait for $order => [$spent $received]",
      "wait for $order",
      "sim:expect @bool($received == 6e17)",
      "sim:expect @bool($spent == 100e18)",
      `sim:expect @bool(@balance(${GNO} @me) == @num($gno + 6e17))`,
    );
  });

  it("fills a buy for less than its limit", async () => {
    await fork(
      OPEN_BUY,
      "sim:trigger $order fill --spent 120e18",
      "wait for $order => [$spent $received]",
      "sim:expect @bool($spent == 120e18)",
      "sim:expect @bool($received == 1e18)",
      `sim:expect @bool(@balance(${WXDAI} @me) == @num($wxdai - 120e18))`,
    );
  });

  it("refuses a fill outside the limit, or by the side the order fixes", async () => {
    for (const [order, options, why] of [
      [OPEN_SELL, "--received 4e17", "at least"],
      [OPEN_SELL, "--spent 90e18", "--received"],
      [OPEN_BUY, "--spent 151e18", "at most"],
      [OPEN_BUY, "--received 2e18", "--spent"],
    ])
      expect(
        await failure(fork(order, `sim:trigger $order fill ${options}`)),
      ).to.contain(why);
  });

  it("is no fill when the settlement fails", async () => {
    // Its owner no longer has what it sells.
    const gone = `exec ${WXDAI} "transfer(address,uint256)" ${GNO} $wxdai`;
    expect(await failure(fork(OPEN_SELL, gone, "wait for $order"))).to.contain(
      "Transaction failed",
    );
  });

  it("expires when its time is over", async () => {
    await fork(
      OPEN_SELL,
      "sim:trigger $order expire",
      "wait for $order => [$spent $received] =?!> Expired $expired",
      "sim:expect $expired",
      `sim:expect @bool(@balance(${WXDAI} @me) == $wxdai)`,
      // And by itself when the script lets it pass.
      OPEN_SELL,
      "wait 1h",
      "wait for $order =!> Expired",
      `sim:expect @bool(@balance(${GNO} @me) == $gno)`,
    );
  });

  it("gives the native token back when a native sell expires or is cancelled", async () => {
    for (const [event, refusal] of [
      ["expire", "Expired"],
      ["cancel", "Cancelled"],
    ])
      await fork(
        `set $native @balance(${ZERO_ADDRESS} @me)`,
        `cow:sell 1e18 ${ZERO_ADDRESS} to ${GNO} --min 5e17 --async true => [$order]`,
        `sim:trigger $order ${event}`,
        `wait for $order =!> ${refusal}`,
        // All but the gas.
        `sim:expect @bool(@balance(${ZERO_ADDRESS} @me) > @num($native - 1e17))`,
      );
  });

  it("is filled in the fork where it was, and open outside it", async () => {
    await fork(
      OPEN_SELL,
      "sim:fork --using anvil (",
      "  wait for $order",
      `  sim:expect @bool(@balance(${GNO} @me) == @num($gno + 5e17))`,
      ")",
      `sim:expect @bool(@balance(${GNO} @me) == $gno)`,
      "sim:trigger $order fill --received 7e17",
      `sim:expect @bool(@balance(${GNO} @me) == @num($gno + 7e17))`,
    );
  });

  it("is told by @cow:order as it was when read", async () => {
    await fork(
      OPEN_SELL,
      "set [$before $nothing] @cow:order($order)",
      "sim:trigger $order fill --received 6e17",
      "set [$after [$spent $received]] @cow:order($order)",
      'sim:expect @bool($before == "open")',
      'sim:expect @bool($after == "filled")',
      "sim:expect @bool($spent == 100e18)",
      "sim:expect @bool($received == 6e17)",
      OPEN_SELL,
      "sim:trigger $order cancel",
      "set [$last $none] @cow:order($order)",
      'sim:expect @bool($last == "cancelled")',
    );
  });

  it("cannot be filled before its owner has pre-signed it", async () => {
    expect(
      await failure(
        simulate(`load sim
load cow
sim:fork --using anvil --as ${CONTRACT_OWNER} (
  batch (
    cow:sell 100e18 ${WXDAI} to ${GNO} --min 5e17 --async true => [$order]
    sim:trigger $order fill
  )
)`),
      ),
    ).to.contain("batch");
  });
});

describe("Cow > commands > sell > proposed by one owner, executed by another", () => {
  it("keeps the order valid for days, and fills it once the other owner executes the proposal", async () => {
    server.use(
      ...safeServiceHandlers,
      http.post(
        "https://api.cow.fi/xdai/api/v1/orders",
        async ({ request }) => {
          const body = (await request.json()) as any;
          cowState.orders.push(body);
          return HttpResponse.json(orderUid(body, body.from), { status: 201 });
        },
      ),
    );
    serviceState.reset();
    serviceState.serveProposals = true;
    cowState.reset();
    cowOrderWatchTiming.every = 10;
    followTiming.every = 200;
    const client = getPublicClient();
    const [walletA, walletB] = getWalletClients();
    const [ownerA, ownerB] = [walletA, walletB].map((w) => w.account!.address);

    /** A run as `owner`: sends its transactions, signs Safe transactions. */
    const run = (
      script: string,
      owner: Address,
      onLog?: (l: string) => void,
    ) => {
      const boxes = new Map<string, Entry>();
      const evm = new Interpreter(evml.registry, {
        account: owner,
        transports: getTransports(),
        onEntry: boxListener((snapshot) => boxes.set(snapshot.id, snapshot)),
        onLog,
      });
      evm.switchChainId(gnosis.id);
      const wallet = owner === ownerA ? walletA : walletB;
      const done = evm.interpret(script, async (action: Action) => {
        if (isTransactionAction(action)) {
          const hash = await wallet.sendTransaction({
            account: wallet.account!,
            chain: gnosis,
            to: action.to,
            data: action.data,
            value: action.value,
            gas: 2_000_000n,
          });
          return client.waitForTransactionReceipt({ hash });
        }
        if (
          isWalletAction(action) &&
          action.method === "eth_signTypedData_v4"
        ) {
          const typed = JSON.parse(action.params[1]);
          const m = typed.message;
          return wallet.signTypedData({
            account: wallet.account!,
            domain: {
              chainId: BigInt(typed.domain.chainId),
              verifyingContract: typed.domain.verifyingContract,
            },
            types: { SafeTx: typed.types.SafeTx },
            primaryType: "SafeTx",
            message: {
              ...m,
              value: BigInt(m.value),
              operation: Number(m.operation),
              safeTxGas: BigInt(m.safeTxGas),
              baseGas: BigInt(m.baseGas),
              gasPrice: BigInt(m.gasPrice),
              nonce: BigInt(m.nonce),
            },
          });
        }
        throw new Error(`unexpected request: ${JSON.stringify(action)}`);
      });
      return { done, boxes: () => [...boxes.values()] };
    };

    try {
      const logs: string[] = [];
      await run(
        `load safe\nsafe:new ${ownerA} ${ownerB} --threshold 2 --salt ${Date.now()}`,
        ownerA,
        (l) => logs.push(l),
      ).done;
      const safe = logs
        .map((l) => /Deploying new Safe at (0x[0-9a-fA-F]{40})/.exec(l)?.[1])
        .find(Boolean) as Address;

      // Owner A proposes: the order is posted, and A's run follows it.
      const proposer = run(
        `load safe
load swaps\nload cow
safe:propose ${safe} (
  cow:sell 100e18 ${WXDAI} to ${GNO} --min 5e17 --async true
)`,
        ownerA,
      );
      const proposed = proposer.done;
      while (serviceState.proposals.length === 0)
        await new Promise((r) => setTimeout(r, 50));

      const order = cowState.orders[0];
      expect(order.signingScheme).to.eq("presign");
      const now = (await client.getBlock()).timestamp;
      const week = 7n * 24n * 3600n;
      expect(BigInt(order.validTo) > now + week - 120n).to.be.true;
      expect(BigInt(order.validTo) <= now + week + 120n).to.be.true;

      // Owner B executes it by hash, adding the second approval.
      const safeTxHash = serviceState.proposals[0].contractTransactionHash;
      await run(`load safe\nsafe:execute ${safe} ${safeTxHash}`, ownerB).done;
      await proposed;

      expect(
        await client.readContract({
          address: SETTLEMENT,
          abi: settlementAbi,
          functionName: "preSignature",
          args: [orderUid(order, safe)],
        }),
      ).to.eq(BigInt(keccak256(toHex("GPv2Signing.Scheme.PreSign"))));
      const box = proposer.boxes().find((b) => b.title.startsWith("CoWSwap"));
      expect(box?.history).to.include("Waiting for its owner to pre-sign it");
      expect(box?.state).to.eq("done");
      expect(box?.detail).to.eq("Filled: 100 WXDAI → 0.5 GNO (200 WXDAI/GNO)");
    } finally {
      server.resetHandlers();
      cowOrderWatchTiming.every = 15_000;
      followTiming.every = 15_000;
    }
  }, 120_000);
});
