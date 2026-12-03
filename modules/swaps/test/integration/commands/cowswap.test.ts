import "../../setup";
import { afterEach, beforeAll, beforeEach, describe, it } from "bun:test";
import {
  type Action,
  type BatchedAction,
  type BoxSnapshot,
  isTransactionAction,
  isWalletAction,
} from "@evmcrispr/sdk";
import {
  expect,
  getPublicClient,
  getTransports,
  getWalletClients,
} from "@evmcrispr/test-utils";
import { describeCommand, evml, Interpreter } from "@evmcrispr/test-utils/evml";
import { HttpResponse, http } from "@evmcrispr/test-utils/msw/server";
import type { Address, Hex, WalletClient } from "viem";
import {
  concat,
  decodeFunctionData,
  encodePacked,
  hashTypedData,
  keccak256,
  parseAbi,
  toHex,
} from "viem";
import { gnosis } from "viem/chains";
import { followTiming } from "../../../../safe/src/utils/follow";
import {
  safeServiceHandlers,
  serviceState,
} from "../../../../safe/test/fixtures/msw-handlers";
import { cowOrderWatchTiming } from "../../../src/venues/lib/cowWatch";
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

describeCommand("swap --using CoWSwap (no wallet)", {
  describeName: "Swaps > commands > swap --using CoWSwap (no wallet)",
  module: "swaps",
  preamble: "load swaps",
  errorCases: [
    {
      name: "should fail when no execution context is available",
      script: `swaps:swap 100e18 ${WXDAI} to ${GNO} --using CoWSwap --min 1`,
      error: "require an execution context with wallet access",
    },
    {
      name: "should refuse to sell the native token",
      script: `swaps:swap 1e18 ${ZERO_ADDRESS} to ${GNO} --using CoWSwap --min 1`,
      error: "cannot sell the native token",
    },
    {
      name: "should be rejected inside a batch",
      script: `batch (
  swaps:swap 100e18 ${WXDAI} to ${GNO} --using CoWSwap --min 1
)`,
      error: "cannot run inside a batch",
    },
  ],
});

describe("Swaps > commands > swap --using CoWSwap > with wallet", () => {
  let walletClient: WalletClient;

  beforeAll(() => {
    walletClient = getWalletClients()[0];
  });

  beforeEach(() => cowState.reset());

  /** Interpreter wired to a wallet that answers eth_signTypedData_v4,
   *  capturing the typed data the venue asked to sign. */
  function createRunner() {
    const account = walletClient.account!;
    const boxes = new Map<string, BoxSnapshot>();
    const evm = new Interpreter(evml.registry, {
      account: account.address,
      transports: getTransports(),
      onBox: (snapshot: BoxSnapshot) => boxes.set(snapshot.id, snapshot),
    });
    evm.switchChainId(gnosis.id);

    let typedData: any;
    const actionCallback = async (action: Action) => {
      if (isWalletAction(action) && action.method === "eth_signTypedData_v4") {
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
      getTypedData: () => typedData,
      boxes: () => [...boxes.values()],
    };
  }

  it("signs and posts a sell order, returning only the relayer approval", async () => {
    const { account, evm, actionCallback, getTypedData } = createRunner();

    const actions = await evm.interpret(
      `load swaps
swaps:swap 100e18 ${WXDAI} to ${GNO} --using CoWSwap --min 5e17`,
      actionCallback,
    );

    // Only on-chain action: approve the vault relayer for the full sell
    // amount (quote sellAmount + fee folded back in).
    expect(actions).to.have.length(1);
    const approve = actions[0] as { to: string; data: `0x${string}` };
    expect(approve.to).to.eq(WXDAI);
    const approval = decodeFunctionData({ abi: erc20Abi, data: approve.data });
    expect(approval.args).to.eql([VAULT_RELAYER, AMOUNT]);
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
        `load swaps
swaps:swap 100e18 ${WXDAI} to ${GNO} --using CoWSwap --min 5e17`,
        actionCallback,
      );
    } finally {
      server.resetHandlers();
      cowOrderWatchTiming.every = 15_000;
    }

    const box = boxes().find((b) => b.title.startsWith("CoWSwap"));
    expect(box?.title).to.eq("CoWSwap 100 WXDAI → GNO");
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
      `load swaps
swaps:swap 100e18 ${WXDAI} to ${GNO} --using CoWSwap`,
      actionCallback,
    );

    const order = cowState.orders[0];
    expect(order.buyAmount).to.eq(
      ((COW_MOCK_BUY_AMOUNT * 9950n) / 10000n).toString(),
    );
  });

  it("places buy orders for exact-output swaps capped by --max", async () => {
    const { evm, actionCallback } = createRunner();

    const actions = await evm.interpret(
      `load swaps
swaps:swap-to 1e18 ${GNO} from ${WXDAI} --using CoWSwap --max 150e18`,
      actionCallback,
    );

    expect(actions).to.have.length(1);
    const approval = decodeFunctionData({
      abi: erc20Abi,
      data: (actions[0] as any).data,
    });
    expect(approval.args).to.eql([VAULT_RELAYER, 150n * 10n ** 18n]);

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

describe("Swaps > commands > swap --using CoWSwap > from a contract", () => {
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

  /** An orderbook that answers each order with the uid GPv2 gives it. */
  function answerTrueUids() {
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
  }

  it("pre-signs the order on-chain inside a batch, with nothing signed off-chain", async () => {
    answerTrueUids();
    const { evm, actionCallback, walletRequests } = contractRunner();

    const actions = await evm.interpret(
      `load swaps
batch (
  swaps:swap 100e18 ${WXDAI} to ${GNO} --using CoWSwap --min 5e17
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

  it("refuses a uid from the orderbook that is not the order's own", async () => {
    // The shared mock answers every order with the same made-up uid.
    const { evm, actionCallback } = contractRunner();

    const error = await evm
      .interpret(
        `load swaps
batch (
  swaps:swap 100e18 ${WXDAI} to ${GNO} --using CoWSwap --min 5e17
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

describe("Swaps > commands > swap --using CoWSwap > inside safe:execute", () => {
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
load swaps
safe:execute ${safe} (
  swaps:swap 100e18 ${WXDAI} to ${GNO} --using CoWSwap --min 5e17
)`,
        actionCallback,
      );

      expect(walletRequests).to.have.length(0);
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

describe("Swaps > commands > swap --using CoWSwap > inside sim:fork", () => {
  beforeEach(() => cowState.reset());

  /** Runs a script and records any request for an off-chain signature. */
  async function simulate(script: string) {
    const wallet = getWalletClients()[0];
    const boxes = new Map<string, BoxSnapshot>();
    const evm = new Interpreter(evml.registry, {
      account: wallet.account!.address,
      transports: getTransports(),
      onBox: (snapshot: BoxSnapshot) => boxes.set(snapshot.id, snapshot),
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
load swaps
sim:fork --using anvil (
  sim:set-balance @me 1000e18
  swaps:wrap 200e18
  set $gno @balance(${GNO} @me)
  set $wxdai @balance(${WXDAI} @me)
  swaps:swap 100e18 ${WXDAI} to ${GNO} --using CoWSwap --min 5e17
  sim:expect @bool(@balance(${GNO} @me) == @num($gno + 5e17))
  sim:expect @bool(@balance(${WXDAI} @me) == @num($wxdai - 100e18))
)`);

    expect(walletRequests).to.have.length(0);
    expect(cowState.orders).to.have.length(0);
    expect(cowState.quoteRequests).to.have.length(1);
    const box = boxes.find((b) => b.title.startsWith("CoWSwap"));
    expect(box?.title).to.eq("CoWSwap 100 WXDAI → GNO");
    expect(box?.state).to.eq("done");
    expect(box?.detail).to.eq(
      "Filled at its limit (simulated): 100 WXDAI → 0.5 GNO",
    );
  });

  it("fills a Safe's order once the Safe has pre-signed it on the fork", async () => {
    const { walletRequests, boxes } = await simulate(`load sim
load swaps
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
    swaps:swap 100e18 ${WXDAI} to ${GNO} --using CoWSwap --min 5e17
  )
  sim:expect @bool(@balance(${GNO} $safe) == @num($gno + 5e17))
  sim:expect @bool(@balance(${WXDAI} $safe) == 0)
)`);

    expect(cowState.orders).to.have.length(0);
    expect(
      walletRequests.filter(
        (a) => isWalletAction(a) && a.method === "eth_signTypedData_v4",
      ),
    ).to.have.length(0);
    const box = boxes.find((b) => b.title.startsWith("CoWSwap"));
    expect(box?.state).to.eq("done");
    expect(box?.detail).to.eq(
      "Filled at its limit (simulated): 100 WXDAI → 0.5 GNO",
    );
  });
});

describe("Swaps > commands > swap --using CoWSwap > proposed by one owner, executed by another", () => {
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
      const boxes = new Map<string, BoxSnapshot>();
      const evm = new Interpreter(evml.registry, {
        account: owner,
        transports: getTransports(),
        onBox: (snapshot: BoxSnapshot) => boxes.set(snapshot.id, snapshot),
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
load swaps
safe:propose ${safe} (
  swaps:swap 100e18 ${WXDAI} to ${GNO} --using CoWSwap --min 5e17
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
