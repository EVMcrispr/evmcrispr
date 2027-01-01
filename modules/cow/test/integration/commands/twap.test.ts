import "../../setup";
import { beforeAll, describe, expect, it } from "bun:test";
import {
  buildSafeTx,
  CANONICAL_DEPLOYMENT,
  encodeExecTransaction,
  encodeSafeDeployment,
  predictSafeAddress,
  preValidatedSignature,
  safeFactoryAbi,
  safeInitializer,
} from "@evmcrispr/module-safe/transactions";
import type { Action, TransactionAction } from "@evmcrispr/sdk";
import { BindingsSpace, isTransactionAction, Num } from "@evmcrispr/sdk";
import type { Entry } from "@evmcrispr/sdk/host";
import {
  getPublicClient,
  getTransports,
  getWalletClients,
} from "@evmcrispr/test-utils";
import {
  boxListener,
  evml,
  expectDeclaredFailure,
  Interpreter,
} from "@evmcrispr/test-utils/evml";
import type { Address, Hex } from "viem";
import {
  decodeFunctionData,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  hashTypedData,
  keccak256,
  parseAbi,
  stringToHex,
  toFunctionSelector,
  zeroHash,
} from "viem";
import { gnosis } from "viem/chains";
import { buildOrderTypedData, COW_VAULT_RELAYER } from "../../../src/order/api";
import {
  COMPOSABLE_COW,
  cowAbi,
  cowTwap,
  decodeSchedule,
  orderHash,
} from "../../../src/twap/cow";
import { TWAP_NETWORKS } from "../../../src/twap/networks";
import { findReference } from "../../../src/twap/reference";
import type { TwapReference } from "../../../src/twap/types";
import {
  GNO,
  plannedTwap,
  safeCalls,
  WXDAI,
  ZERO_ADDRESS,
} from "../../fixtures";

const tradeAbi = parseAbi([
  "struct Params { address handler; bytes32 salt; bytes staticInput; }",
  "struct Order { address sellToken; address buyToken; address receiver; uint256 sellAmount; uint256 buyAmount; uint32 validTo; bytes32 appData; uint256 feeAmount; bytes32 kind; bool partiallyFillable; bytes32 sellTokenBalance; bytes32 buyTokenBalance; }",
  "function getTradeableOrderWithSignature(address owner, Params params, bytes offchainInput, bytes32[] proof) view returns (Order order, bytes signature)",
  "function hash(Params params) pure returns (bytes32)",
  "function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)",
]);

describe("Cow > TWAP on a Gnosis fork", () => {
  const client = getPublicClient();
  const wallet = getWalletClients()[6];
  const controller = wallet.account!.address;
  // The Safe the orders are placed from: the controller is its only owner.
  let safe: Address;
  let first: TwapReference;
  let signature: Hex;
  let digest: Hex;
  const total = 12n * 10n ** 18n;
  // A Safe's first TWAP replaces its fallback handler, which the Safe
  // review gate refuses unless allowed.
  const allowHandler =
    "--allow-fallback-handler-to 0x2f55e8b20D0B9FEFA187AA7d00B6Cbe563605bF5";
  const script = (name = "$order", extra = "") =>
    `cow:twap ${total} ${WXDAI} to ${GNO} --parts 3 --every 3600 --min 4 --offline true ${extra} => [${name}]`;
  /** The body run from the Safe, one Safe transaction. */
  const inSafe = (body: string, owner = safe) =>
    `load safe\nsafe:execute ${owner} ${allowHandler} (\n${body}\n)`;
  const safeNonceAbi = parseAbi(["function nonce() view returns (uint256)"]);
  let saltCount = 0n;
  /** A new 1-of-1 Safe of the controller, holding `funds` WXDAI. */
  async function newSafe(funds = total): Promise<Address> {
    const deployment = CANONICAL_DEPLOYMENT;
    const initializer = safeInitializer(
      [controller],
      1n,
      deployment.fallbackHandler,
    );
    const bytecode = await client.readContract({
      address: deployment.proxyFactory,
      abi: safeFactoryAbi,
      functionName: "proxyCreationCode",
    });
    const salt = BigInt(Date.now()) * 1000n + saltCount++;
    const address = predictSafeAddress(deployment, bytecode, initializer, salt);
    await send(encodeSafeDeployment(deployment, initializer, salt));
    if (funds > 0n)
      await send({
        to: WXDAI,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: "transfer",
          args: [address, funds],
        }),
      });
    return address;
  }

  async function send(action: TransactionAction) {
    const hash = await wallet.sendTransaction({
      account: wallet.account!,
      chain: gnosis,
      to: action.to,
      data: action.data,
      value: action.value,
      gas: 5000000n,
    });
    const receipt = await client.waitForTransactionReceipt({ hash });
    expect(receipt.status).toBe("success");
    return receipt;
  }

  async function run(
    source: string,
    execute = true,
    logs?: string[],
    boxes?: Entry[],
  ) {
    const interpreter = new Interpreter(evml.registry, {
      account: controller,
      transports: getTransports(),
      follow: false,
      onLog: logs ? (message: string) => logs.push(message) : undefined,
      onEntry: boxListener((box) => boxes?.push(box)),
    });
    interpreter.switchChainId(100);
    const actions = await interpreter.interpret(
      `load swaps\nload cow\n${source}`,
      execute
        ? async (action: Action) => {
            if (!isTransactionAction(action))
              throw new Error("TWAP attempted a wallet/API action");
            return send(action);
          }
        : undefined,
    );
    return { interpreter, actions };
  }
  /** A mined order, resolved from the hash the command bound. */
  const reference = (interpreter: Interpreter, name = "$order") =>
    findReference(
      client,
      100,
      interpreter.getBinding(name, BindingsSpace.USER),
    );
  const balance = (account: Address) =>
    client.readContract({
      address: WXDAI,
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

  beforeAll(async () => {
    const hash = await wallet.sendTransaction({
      account: wallet.account!,
      chain: gnosis,
      to: WXDAI,
      data: encodeFunctionData({
        abi: parseAbi(["function deposit() payable"]),
        functionName: "deposit",
      }),
      value: 200n * 10n ** 18n,
    });
    await client.waitForTransactionReceipt({ hash });
    safe = await newSafe(4n * total);
  });

  it("refuses an account: a TWAP is owned by a Safe", async () => {
    await expect(run(script(), false)).rejects.toThrow(
      `cow:twap places an order a Safe owns, and ${controller} is not a Safe: run it inside safe:execute`,
    );
  });

  it("registers a Safe's order with a mining-time start, its tokens staying in the Safe", async () => {
    const held = await balance(safe);
    const { interpreter, actions } = await run(inSafe(script()));
    // One Safe transaction: nothing deployed, nothing moved.
    expect(actions.length).toBe(1);
    first = await reference(interpreter);
    expect(first.owner).toBe(safe);
    expect(await balance(safe)).toBe(held);
    expect(await allowance(safe)).toBe(total);
    const state = await cowTwap.status(client, first);
    expect(state.registered).toBe(true);
    expect(state.schedule).toBe("active");
    expect(state.filled).toBe("none");
    expect(BigInt(state.start!)).toBe((await client.getBlock()).timestamp);
    expect(decodeSchedule(first.params).minPartLimit).toBe(2n);
    expect(decodeSchedule(first.params).receiver).toBe(safe);
    expect(
      await client.readContract({
        address: COMPOSABLE_COW,
        abi: tradeAbi,
        functionName: "hash",
        args: [first.params],
      }),
    ).toBe(first.orderHash);
  }, 120000);

  it("produces a valid ERC-1271 order signature and distinct time parts", async () => {
    const [order, sig] = await client.readContract({
      address: COMPOSABLE_COW,
      abi: tradeAbi,
      functionName: "getTradeableOrderWithSignature",
      args: [first.owner, first.params, "0x", []],
    });
    signature = sig;
    const typed = JSON.parse(
      buildOrderTypedData(100, {
        ...order,
        kind: "sell",
        sellTokenBalance: "erc20",
        buyTokenBalance: "erc20",
      }),
    );
    digest = hashTypedData(typed);
    expect(
      await client.readContract({
        address: first.owner,
        abi: tradeAbi,
        functionName: "isValidSignature",
        args: [digest, signature],
      }),
    ).toBe("0x1626ba7e");
    expect(order.sellAmount).toBe(total / 3n);
    expect(order.buyAmount).toBe(2n);
    expect(order.receiver).toBe(safe);
    await client.request({
      method: "evm_increaseTime" as any,
      params: [3600] as any,
    });
    await client.request({ method: "evm_mine" as any });
    const [next] = await client.readContract({
      address: COMPOSABLE_COW,
      abi: tradeAbi,
      functionName: "getTradeableOrderWithSignature",
      args: [first.owner, first.params, "0x", []],
    });
    expect(next.validTo).toBe(order.validTo + 3600);
  }, 120000);

  it("cancels only from the Safe that owns the order, which keeps its tokens", async () => {
    // Neither another account nor the Safe's own owner, outside the Safe.
    const stranger = new Interpreter(evml.registry, {
      account: getWalletClients()[7].account!.address,
      transports: getTransports(),
      follow: false,
    });
    stranger.switchChainId(100);
    await expect(
      stranger.interpret(
        `load swaps\nload cow\ncow:twap-cancel ${first.orderHash}`,
      ),
    ).rejects.toThrow(`TWAP is cancelled by the Safe that owns it, ${safe}`);
    await expect(
      run(`cow:twap-cancel ${first.orderHash}`, false),
    ).rejects.toThrow("the Safe that owns it");
    const params = { ...first.params, salt: zeroHash };
    await expect(
      run(inSafe(`cow:twap-cancel ${orderHash(params)}`), false),
    ).rejects.toThrow("was not found on Gnosis");
    await expect(
      run(inSafe(`cow:twap-cancel '${JSON.stringify(first)}'`), false),
    ).rejects.toThrow("<order> must be a bytes32 hex string");

    const held = await balance(safe);
    await run(inSafe(`cow:twap-cancel ${first.orderHash}`));
    await expect(
      client.readContract({
        address: first.owner,
        abi: tradeAbi,
        functionName: "isValidSignature",
        args: [digest, signature],
      }),
    ).rejects.toThrow();
    expect((await cowTwap.status(client, first)).cancelled).toBe(true);
    // What it had not sold never left the Safe.
    expect(await balance(safe)).toBe(held);
  }, 120000);

  it("distinguishes expiry from fills", async () => {
    const { interpreter } = await run(inSafe(script()));
    const ref = await reference(interpreter);
    await client.request({
      method: "evm_increaseTime" as any,
      params: [10800] as any,
    });
    await client.request({ method: "evm_mine" as any });
    const { interpreter: statusInterpreter } = await run(
      `set $status @cow:twapStatus(${ref.orderHash})`,
      false,
    );
    const state = JSON.parse(
      statusInterpreter.getBinding("$status", BindingsSpace.USER) as string,
    );
    expect(state.schedule).toBe("expired");
    expect(state.filled).toBe("none");
    expect(state.remainingSellBalance).toBe((await balance(safe)).toString());
    await run(inSafe(`cow:twap-cancel ${ref.orderHash}`));
  }, 120000);

  it("registers two orders in one Safe transaction, setting the handler once", async () => {
    const deployment = CANONICAL_DEPLOYMENT;
    const initializer = safeInitializer(
      [controller],
      1n,
      deployment.fallbackHandler,
    );
    const bytecode = await client.readContract({
      address: deployment.proxyFactory,
      abi: safeFactoryAbi,
      functionName: "proxyCreationCode",
    });
    const outer = await newSafe();
    const { interpreter, actions } = await run(
      `load safe\nsafe:execute ${outer} ${allowHandler} (\n${script()}\n${script("$second")}\n)`,
    );
    // One Safe transaction, and no Safe deployed for the orders.
    expect(actions.length).toBe(1);
    expect((actions[0] as TransactionAction).to?.toLowerCase()).toBe(
      outer.toLowerCase(),
    );
    // Set once for both orders.
    const setHandler = toFunctionSelector(
      "function setFallbackHandler(address)",
    ).slice(2);
    expect(
      (actions[0] as TransactionAction).data!.split(setHandler).length - 1,
    ).toBe(1);
    const ref = await reference(interpreter);
    const second = await reference(interpreter, "$second");
    for (const order of [ref, second]) {
      expect(order.owner).toBe(outer);
      expect(decodeSchedule(order.params).receiver).toBe(outer);
      expect(
        await client.readContract({
          address: COMPOSABLE_COW,
          abi: cowAbi,
          functionName: "singleOrders",
          args: [outer, order.orderHash],
        }),
      ).toBe(true);
    }
    // The tokens stay; the allowance covers both orders.
    expect(await balance(outer)).toBe(total);
    expect(await allowance(outer)).toBe(2n * total);
    const fallback = await client.getStorageAt({
      address: outer,
      slot: keccak256(stringToHex("fallback_manager.handler.address")),
    });
    expect(getAddress(`0x${fallback!.slice(-40)}`)).toBe(
      getAddress("0x2f55e8b20D0B9FEFA187AA7d00B6Cbe563605bF5"),
    );

    // The Safe answers its parts' signatures through ComposableCoW.
    const [order, orderSignature] = await client.readContract({
      address: COMPOSABLE_COW,
      abi: tradeAbi,
      functionName: "getTradeableOrderWithSignature",
      args: [outer, ref.params, "0x", []],
    });
    expect(order.sellAmount).toBe(total / 3n);
    expect(
      await client.readContract({
        address: outer,
        abi: tradeAbi,
        functionName: "isValidSignature",
        args: [
          hashTypedData(
            JSON.parse(
              buildOrderTypedData(100, {
                ...order,
                kind: "sell",
                sellTokenBalance: "erc20",
                buyTokenBalance: "erc20",
              }),
            ),
          ),
          orderSignature,
        ],
      }),
    ).toBe("0x1626ba7e");

    const status = await cowTwap.status(client, ref);
    expect(status.registered).toBe(true);
    expect(status.cancelled).toBe(false);
    expect(status.evidence.reasons).toEqual([]);

    // Another Safe registers a copy of the order: the owner's own
    // registration still resolves, so the copy cannot block managing it.
    const salt = BigInt(Date.now()) * 1000n + 999n;
    const copier = predictSafeAddress(deployment, bytecode, initializer, salt);
    await send(encodeSafeDeployment(deployment, initializer, salt));
    await send(
      encodeExecTransaction(
        copier,
        buildSafeTx(
          [
            {
              to: COMPOSABLE_COW,
              data: encodeFunctionData({
                abi: cowAbi,
                functionName: "create",
                args: [ref.params, true],
              }),
            },
          ],
          0n,
          deployment,
        ),
        preValidatedSignature(controller),
      ),
    );
    await expect(
      findReference(client, 100, ref.orderHash, { external: false }),
    ).rejects.toThrow("several");
    const mine = await findReference(client, 100, ref.orderHash, {
      external: false,
      owner: outer,
    });
    expect(mine.owner).toBe(outer);

    await run(
      `load safe\nsafe:execute ${outer} (\ncow:twap-cancel ${ref.orderHash}\n)`,
    );
    const cancelled = await cowTwap.status(client, ref);
    expect(cancelled.registered).toBe(false);
    expect(cancelled.cancelled).toBe(true);
    expect(await allowance(outer)).toBe(2n * total);
    expect(await balance(outer)).toBe(total);
  }, 120000);

  it("registers a loop of `max` orders as one Safe transaction, skipping what it cannot sell", async () => {
    const outer = await newSafe();
    await run(
      `swaps:swap 1e18 ${WXDAI} to ${GNO} --min 1 --only [honeyswap] --to ${outer}`,
    );
    const gnoHeld = await client.readContract({
      address: GNO,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [outer],
    });
    expect(gnoHeld).toBeGreaterThan(3n);
    const sdai = "0xaf204776c7245bF4147c2612BF6e5972Ee483701";
    // The Safe holds none of this one, and the last entry is the buy token
    // itself: one refusal the command names NoBalance, one SameToken.
    const usdc = getAddress(TWAP_NETWORKS[100].usdc);
    const source = [
      "load safe",
      `set $tokens [${WXDAI} ${GNO} ${usdc} ${sdai}]`,
      `safe:execute ${outer} ${allowHandler} (`,
      "  loop $token of $tokens (",
      `    cow:twap max $token to ${sdai} --parts 3 --every 3600 --min 4 --offline true => [$order] =?!> SameToken $same =?!> BelowMinimum $small =?!> NoBalance $empty`,
      "  )",
      ")",
    ].join("\n");

    const dry = await run(source, false);
    expect(dry.actions.length).toBe(1);
    const only = dry.actions[0] as TransactionAction;
    expect(only.to?.toLowerCase()).toBe(outer.toLowerCase());
    const { args } = decodeFunctionData({
      abi: parseAbi([
        "function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)",
      ]),
      data: only.data!,
    });
    expect((args[0] as string).toLowerCase()).toBe(
      CANONICAL_DEPLOYMENT.multiSendCallOnly.toLowerCase(),
    );
    expect(args[3]).toBe(1);
    // A mining-time start registers through createWithContext, each one a
    // call of the Safe's own MultiSend.
    const registerSelector = toFunctionSelector(
      "function createWithContext((address,bytes32,bytes),address,bytes,bool)",
    ).slice(2);
    const registrations = (args[2] as string)
      .toLowerCase()
      .split(registerSelector).length;
    expect(registrations - 1).toBe(2);
    // Each clause carries its own flag, left by the last iteration: sDAI
    // sold for itself. The two tokens it could sell left no refusal at all.
    const flag = (name: string) =>
      dry.interpreter.getBinding(name, BindingsSpace.USER);
    expect([flag("$same"), flag("$small"), flag("$empty")]).toEqual([
      true,
      false,
      false,
    ]);

    await run(source);
    // The Safe owns both orders: its tokens stay, its relayer allowance
    // covers what each order sells, floored to --parts.
    expect(await balance(outer)).toBe(total);
    expect(await allowance(outer)).toBe(total);
    expect(
      await client.readContract({
        address: GNO,
        abi: erc20Abi,
        functionName: "allowance",
        args: [outer, COW_VAULT_RELAYER],
      }),
    ).toBe(gnoHeld - (gnoHeld % 3n));
  }, 180000);

  it("counts neither a proposed order nor a cancelled one in what it approves", async () => {
    const outer = await newSafe();
    await run(`load safe
safe:propose-offline ${outer} (
${script("$proposed")}
) => [$later]
safe:execute ${outer} ${allowHandler} (
${script()}
)`);
    expect(await allowance(outer)).toBe(total);
    const other = await newSafe();
    await run(`load safe
safe:execute ${other} ${allowHandler} (
${script()}
cow:twap-cancel $order
${script("$second")}
)`);
    expect(await allowance(other)).toBe(total);
  });

  it("approves a Safe's own order exactly, keeping an allowance that covers it", async () => {
    const outer = await newSafe();
    const approveFromSafe = async (amount: bigint) => {
      const nonce = await client.readContract({
        address: outer,
        abi: safeNonceAbi,
        functionName: "nonce",
      });
      await send(
        encodeExecTransaction(
          outer,
          buildSafeTx(
            [
              {
                to: WXDAI,
                data: encodeFunctionData({
                  abi: erc20Abi,
                  functionName: "approve",
                  args: [COW_VAULT_RELAYER, amount],
                }),
              },
            ],
            nonce,
            CANONICAL_DEPLOYMENT,
          ),
          preValidatedSignature(controller),
        ),
      );
    };
    const replaced = (logs: string[]) =>
      logs.filter((line) => line.includes("allowed CoW's vault relayer"));

    // An allowance that already covers the order is left as it is.
    await approveFromSafe(5n * total);
    const covered: string[] = [];
    await run(
      `load safe\nsafe:execute ${outer} ${allowHandler} (\n${script()}\n)`,
      true,
      covered,
    );
    expect(await allowance(outer)).toBe(5n * total);
    expect(replaced(covered)).toEqual([]);
    // So it is in a smart block, which decides when it runs.
    await run(
      `load safe\nsafe:execute ${outer} !(\n${script("$smart")}\n)`,
      true,
      covered,
    );
    expect(await allowance(outer)).toBe(5n * total);
    expect(replaced(covered)).toEqual([]);

    // A short one is set to the order's total, not raised by it, and the
    // allowance it replaces is named.
    await approveFromSafe(1n);
    const short: string[] = [];
    const { actions } = await run(
      `load safe\nsafe:execute ${outer} (\n${script("$second")}\n)`,
      true,
      short,
    );
    // WXDAI changes a nonzero allowance directly: one approve, no reset.
    const { args } = decodeFunctionData({
      abi: parseAbi([
        "function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)",
      ]),
      data: (actions[0] as TransactionAction).data!,
    });
    expect(
      safeCalls(args[0], args[2], args[3])
        .filter((call) => call.to === WXDAI)
        .map((call) => call.data),
    ).toEqual([
      encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [COW_VAULT_RELAYER, total],
      }),
    ]);
    expect(await allowance(outer)).toBe(total);
    expect(replaced(short)).toEqual([
      `Warning: ${outer} allowed CoW's vault relayer 0.000000000000000001 WXDAI; this TWAP sets that allowance to 12 WXDAI, so another CoW order of the Safe selling WXDAI may no longer fill.`,
    ]);
  }, 180000);

  it("honors fixed starts and narrow trading windows", async () => {
    const start = (await client.getBlock()).timestamp + 600n;
    const { interpreter } = await run(
      inSafe(script("$order", `--start ${start} --window 60`)),
    );
    const ref = await reference(interpreter);
    expect((await cowTwap.status(client, ref)).schedule).toBe("scheduled");
    await expect(
      client.readContract({
        address: COMPOSABLE_COW,
        abi: tradeAbi,
        functionName: "getTradeableOrderWithSignature",
        args: [ref.owner, ref.params, "0x", []],
      }),
    ).rejects.toThrow();
    for (const [offset, state] of [
      [0n, "active"],
      [59n, "active"],
      [60n, "between-windows"],
      [3600n, "active"],
    ] as const) {
      await client.request({
        method: "evm_setNextBlockTimestamp" as any,
        params: [Number(start + offset)] as any,
      });
      await client.request({ method: "evm_mine" as any });
      expect((await cowTwap.status(client, ref)).schedule).toBe(state);
      const read = client.readContract({
        address: COMPOSABLE_COW,
        abi: tradeAbi,
        functionName: "getTradeableOrderWithSignature",
        args: [ref.owner, ref.params, "0x", []],
      });
      if (state === "between-windows") await expect(read).rejects.toThrow();
      else
        expect((await read)[0].validTo).toBe(
          Number(start + (offset / 3600n) * 3600n + 59n),
        );
    }
    await run(inSafe(`cow:twap-cancel ${ref.orderHash}`));
  }, 120000);

  it("floors an indivisible amount to a multiple of --parts and says what is left", async () => {
    const logs: string[] = [];
    const odd = total + 1n;
    const outer = await newSafe(odd);
    const { actions } = await run(
      inSafe(script().replace(total.toString(), odd.toString()), outer),
      false,
      logs,
    );
    const schedule = decodeSchedule(plannedTwap(actions).params);
    expect(schedule.partSellAmount).toBe(total / 3n);
    expect(schedule.n).toBe(3n);
    const approved = (actions[0] as TransactionAction).data!;
    expect(approved).toContain(total.toString(16));
    expect(approved).not.toContain(odd.toString(16));
    expect(logs).toContainEqual(
      expect.stringContaining("1 base unit of WXDAI stays in the Safe"),
    );
  });

  it("sells the Safe's whole balance with `max`, floored to --parts", async () => {
    const held = await balance(safe);
    expect(held).toBeGreaterThan(0n);
    const { actions } = await run(
      inSafe(script().replace(total.toString(), "max")),
      false,
    );
    const schedule = decodeSchedule(plannedTwap(actions).params);
    expect(schedule.partSellAmount).toBe(held / 3n);
    expect(schedule.n).toBe(3n);
    // A Safe without the token has nothing to sell.
    const empty = await newSafe(0n);
    await expectDeclaredFailure(
      () =>
        run(inSafe(script().replace(total.toString(), "max"), empty), false),
      { name: "NoBalance" },
      "`max` for a Safe holding none of the token",
      /holds no balance to sell/,
    );
  }, 120000);

  it("wraps the native token the Safe sells in the transaction that registers the order", async () => {
    const outer = await newSafe(0n);
    await send({ to: outer, value: 2n * total });
    const { interpreter, actions } = await run(
      inSafe(script().replace(WXDAI, ZERO_ADDRESS), outer),
    );
    expect(actions.length).toBe(1);
    const { args } = decodeFunctionData({
      abi: parseAbi([
        "function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)",
      ]),
      data: (actions[0] as TransactionAction).data!,
    });
    const [deposit] = safeCalls(args[0], args[2], args[3]);
    expect(deposit.to).toBe(WXDAI);
    expect(deposit.data).toBe(toFunctionSelector("function deposit()"));
    expect(deposit.value).toBe(total);
    const ref = await reference(interpreter);
    expect(decodeSchedule(ref.params).sellToken).toBe(WXDAI);
    expect(await balance(outer)).toBe(total);
    expect(await client.getBalance({ address: outer })).toBe(total);
    // `max` wraps and sells all the Safe holds of the native token.
    const all = await run(
      inSafe(
        script("$all").replace(`${total} ${WXDAI}`, `max ${ZERO_ADDRESS}`),
        outer,
      ),
      false,
    );
    expect(decodeSchedule(plannedTwap(all.actions).params).partSellAmount).toBe(
      total / 3n,
    );
  }, 120000);

  it("refuses to sell a token for itself before reading anything", async () => {
    await expectDeclaredFailure(
      () => run(script().replace(GNO, WXDAI), false),
      { name: "SameToken" },
      "an order whose sell and buy token are the same",
      /WXDAI cannot be sold for itself/,
    );
  });

  it("lets =?!> skip an order the command refuses and pass a prepared one through", async () => {
    // Below --parts base units: the command fails before any action exists.
    const tooSmall = script().replace(total.toString(), "2");
    await expectDeclaredFailure(
      () => run(inSafe(tooSmall), false),
      { name: "Unfunded", fields: { parts: 3 } },
      "an amount below --parts base units",
      /at least --parts base units/,
    );
    // A clause carries either a destructure or a flag, so pin both in turn.
    const refused = await run(
      inSafe(`${tooSmall} =?!> Unfunded [$parts]`),
      false,
    );
    expect(refused.actions).toEqual([]);
    expect(
      refused.interpreter.getBinding("$parts", BindingsSpace.USER),
    ).toEqual(Num.fromBigInt(3n));
    const flagged = await run(
      inSafe(`${tooSmall} =?!> Unfunded $skipped`),
      false,
    );
    expect(flagged.actions).toEqual([]);
    expect(flagged.interpreter.getBinding("$skipped", BindingsSpace.USER)).toBe(
      true,
    );
    // A valid order inside a collecting block (no send context) is handed
    // through untouched and the flag reads false.
    const prepared = await run(
      inSafe(`${script()} =?!> Unfunded $skipped`),
      false,
    );
    expect(prepared.actions.length).toBeGreaterThan(0);
    expect(
      prepared.interpreter.getBinding("$skipped", BindingsSpace.USER),
    ).toBe(false);
    expect(plannedTwap(prepared.actions).params).toBeDefined();
  });

  it("rejects missing bounds, fractions and indivisible input in the DSL", async () => {
    for (const [source, message] of [
      [`cow:twap 12 ${ZERO_ADDRESS} to ${WXDAI} => [$order]`, "use swaps:wrap"],
      [`cow:twap 12 ${WXDAI} to ${GNO} => [$order]`, "--parts is required"],
      [
        `cow:twap 12 ${WXDAI} to ${GNO} --parts 3 --every 60 => [$order]`,
        "Exactly one of --min, --min-price or --price-protection",
      ],
      [script().replace(total.toString(), "2"), "at least --parts"],
      [script().replace("--parts 3", "--parts 2.5"), "whole number"],
      [script().replace("--every 3600", "--every 0.5"), "whole number"],
      [script().replace(total.toString(), "12.5"), "whole number"],
    ])
      await expect(run(inSafe(source), false)).rejects.toThrow(message);
  });

  /** Inside the fork, a new Safe of the controller: one deployed on the
   *  test chain is not on the fork. */
  const simSafe = (body: string, funding: string) =>
    [
      "load sim",
      "sim:fork --using anvil (",
      "  sim:set-balance @me 100e18",
      `  set $salt ${Date.now()}`,
      "  set $safe @safe:address(@me $salt)",
      "  safe:new @me --salt $salt",
      `  ${funding}`,
      `  safe:execute $safe ${allowHandler} (`,
      `    ${body}`,
      "  )",
      "  set $simStatus @cow:twapStatus($order)",
      ")",
    ].join("\n");
  const simStatus = (interpreter: Interpreter) =>
    JSON.parse(
      interpreter.getBinding("$simStatus", BindingsSpace.USER) as string,
    );

  it("creates a TWAP inside sim:fork without wallet signing or live API submission", async () => {
    const { interpreter } = await run(
      `load safe\n${simSafe(script(), `swaps:wrap 12e18\n  exec ${WXDAI} "transfer(address,uint256)" $safe 12e18`)}`,
      false,
    );
    const status = simStatus(interpreter);
    expect(status.registered).toBe(true);
    expect(status.remainingSellBalance).toBe(total.toString());
  }, 120000);

  it("creates a TWAP for the native token inside sim:fork, with no wrap before it", async () => {
    const { interpreter } = await run(
      `load safe\n${simSafe(script().replace(WXDAI, ZERO_ADDRESS), "send $safe --value 12e18")}`,
      false,
    );
    const status = simStatus(interpreter);
    expect(status.registered).toBe(true);
    expect(status.remainingSellBalance).toBe(total.toString());
  }, 120000);
});
