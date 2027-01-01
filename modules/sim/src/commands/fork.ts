import type {
  Action,
  BlockExpressionNode,
  CallFrame,
  ComposeCtx,
  ComposeFork,
  ComposeTx,
  ReceiptLog,
  RelayHandler,
  Report,
  TransactionAction,
} from "@evmcrispr/sdk";
import {
  chainLabel,
  checkReceiptEvents,
  defineCommand,
  detectDelegation,
  ErrorException,
  isBatchedAction,
  isRpcAction,
  isSmartBatchAction,
  isTerminalAction,
  isTransactionAction,
  isWalletAction,
  Num,
  RevertError,
  resolveChainId,
  timeText,
} from "@evmcrispr/sdk";
import { checkReadOnlyAssertion } from "@evmcrispr/sdk/onchain";
import {
  type Address,
  encodeAbiParameters,
  type Hex,
  keccak256,
  numberToHex,
  slice,
  toHex,
} from "viem";
import type Sim from "..";
import type { SimMode } from "..";
import { SIMULATION_MODES } from "../argTypes";
import { ARB_SYS, ARB_SYS_BYTECODE, needsArbSys } from "../lib/arb-sys";
import type { BalanceChange } from "../lib/backend";
import {
  foldBalanceChanges,
  tracedBalanceChanges,
} from "../lib/balance-changes";
import { ComposeUnsupported, composersOf } from "../lib/composer";
import {
  DELEGATOR_ADDRESS,
  DELEGATOR_BYTECODE,
  delegationDesignator,
  encodeBatchExecute,
} from "../lib/delegate";
import {
  DELEGATECALL_SHADOW,
  delegatecallData,
  delegatecallStub,
  delegatecallSuggestionLog,
} from "../lib/delegatecall";
import { ForkEntry } from "../lib/fork-entry";
import {
  collectSwitchTargets,
  ForkManager,
  type SavedChain,
  type TenderlyAuth,
} from "../lib/forks";
import { rpcPrefix } from "../lib/modes";
import { matchesSourceEvent, type PendingDelivery } from "../lib/relay";
import { buildWaitActions } from "../lib/wait";

const BALANCE_OF_ABI = [
  {
    type: "function",
    name: "balanceOf",
    inputs: [{ name: "", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
] as const;

// How many storage slots to probe when locating a token's balance mapping.
const DEAL_MAX_SLOT = 25;

/** Why a run gives no suggestions rather than ones it cannot vouch for. */
class SuggestionsError extends Error {}

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.",
  },
  name: "fork",
  description: "Fork the blockchain and execute commands in a simulation.",
  batchable: false,
  args: [
    {
      name: "block",
      type: "block",
      description: "Commands to execute in the fork",
    },
  ],
  opts: [
    {
      name: "block-number",
      type: "number",
      description: "Block number to fork from",
    },
    {
      name: "as",
      type: "address",
      description:
        "Account the block is run by: `@me` inside the fork, impersonated for every transaction that names no other sender. Defaults to the connected account.",
    },
    {
      name: "on",
      type: "chain",
      description:
        "Chain to fork (name or id), and the chain --block-number is a block of. Defaults to the current chain.",
    },
    {
      name: "from",
      type: "address",
      description: "Deprecated: use --as.",
      deprecated: "Write `sim:fork --as <address>` instead.",
    },
    {
      name: "auth-token",
      type: "string",
      description: "RPC provider authentication token",
    },
    {
      name: "using",
      type: "simulation-mode",
      description:
        "Simulation backend (anvil, hardhat, tenderly, tenderly-multichain, ethereumjs, revm, rpc: the chain's own node, through eth_simulateV1)",
    },
  ],
  async run(module: Sim, { block }, { opts, interpreters, report }) {
    const { interpretNode } = interpreters;
    const blockExpressionNode = block as BlockExpressionNode;

    const pin = opts["block-number"];
    let blockNumber: number | undefined;
    if (pin !== undefined) {
      const n = Num(pin);
      blockNumber = Number(n.toBigInt());
      if (
        !n.isInteger() ||
        !Number.isSafeInteger(blockNumber) ||
        blockNumber < 0
      )
        throw new ErrorException(
          "--block-number must be a non-negative safe integer",
        );
    }
    if (opts.as?.value && opts.from?.value) {
      throw new ErrorException(
        "--as and --from name the same thing: keep --as (--from is deprecated)",
      );
    }
    const from = opts.as?.value ?? opts.from?.value;
    // The script's own account and chain, restored once the fork ends:
    // --as and --on only hold inside the fork.
    const previousAccount = await module
      .getConnectedAccount()
      .catch(() => undefined);
    const previousChainId = await module.getChainId();
    const using = opts.using?.toString() as SimMode | undefined;
    const tenderlyOpt = opts["auth-token"]?.value as string | undefined;

    const chainId =
      opts.on === undefined ? previousChainId : resolveChainId(opts.on);

    const mode: SimMode = using ?? (tenderlyOpt ? "tenderly" : "revm");
    if (!SIMULATION_MODES.includes(mode)) {
      throw new ErrorException(
        `Unknown simulation backend: "${mode}". Supported: ${SIMULATION_MODES.join(", ")}`,
      );
    }

    let auth: TenderlyAuth | undefined;
    if (mode === "tenderly" || mode === "tenderly-multichain") {
      // set up your access-key, if you don't have one or you want to generate
      // a new one follow https://dashboard.tenderly.co/account/authorization
      if (!tenderlyOpt) {
        throw new ErrorException(
          `--using ${mode} requires --auth-token user/project/accessKey`,
        );
      }
      const [user, project, accessKey] = tenderlyOpt.split("/") || [];
      if (!accessKey) {
        throw new ErrorException(
          "Invalid --auth-token option. Expected format: user/project/accessKey",
        );
      }
      auth = { user, project, accessKey };
    }

    const switchTargets = collectSwitchTargets(blockExpressionNode);
    const entry = new ForkEntry(module, report, mode, chainId, switchTargets);
    const forkManager = new ForkManager(module, mode, {
      blockNumber,
      auth,
      // The environments API needs every network at creation time, so scan
      // the block for literal switch targets upfront.
      multichainTargets:
        mode === "tenderly-multichain" ? switchTargets : undefined,
    });

    try {
      await forkManager.init(chainId);
    } catch (err) {
      entry.stopped(err, []);
      throw err;
    }
    entry.running(chainId, forkManager.tenderlyLinks);
    module.mode = mode;
    module.activeChainId = chainId;
    if (from) {
      module.context.setConnectedAccount(from);
    }
    module.context.setClient(forkManager.active.publicClient);

    // Suggested assertions: what the host asked for, the logs the run
    // leaves on this chain, and the executor's balance before it. Nothing
    // here may fail the fork: a simulation needs no account, and a
    // suggestion is an extra.
    const suggest = module.context.suggest;
    const runLogs: ReceiptLog[] = [];
    // Gas the run used, and what the fork charged for it (in-process
    // backends charge nothing).
    const runGas = { used: 0n, paid: 0n };
    const payer = suggest
      ? await module.getConnectedAccount().catch(() => undefined)
      : undefined;
    const executor = suggest?.executor ?? payer;
    const nativeBefore =
      suggest && executor
        ? await forkManager.active.publicClient
            .getBalance({ address: executor })
            .catch(() => undefined)
        : undefined;

    // Where the chain's own currency went. A chain logs transfers of it only
    // from Glamsterdam (EIP-7708), and never fees, so each transaction's
    // state changes are read instead, which holds on every chain: the
    // in-process backends report them, and a node is asked for its state
    // diff. Folded per account over the run (first before, last after).
    const nativeChanges = new Map<
      Address,
      { before: bigint; after?: bigint }
    >();
    let miner: Promise<Address | undefined> | undefined;
    // Set when a transaction's state changes could not be read: the
    // suggestions would then miss where its currency went, so none are
    // given and the run says why.
    let untraced: string | undefined;

    const prefix = rpcPrefix(mode);
    let relaySeq = 0;

    const withImpersonation = async <T>(
      sender: string,
      fn: () => Promise<T>,
    ): Promise<T> => {
      const walletClient = forkManager.active.walletClient;
      if (mode === "anvil" || mode === "hardhat") {
        await walletClient!.request({
          method: `${mode}_impersonateAccount` as any,
          params: [sender] as any,
        });
      }
      try {
        return await fn();
      } finally {
        if (mode === "anvil" || mode === "hardhat") {
          await walletClient!.request({
            method: `${mode}_stopImpersonatingAccount` as any,
            params: [sender] as any,
          });
        }
      }
    };

    // ── Cross-chain relay ────────────────────────────────────────────────

    /** Transfers that reached their destination, for `transferOf`. */
    const delivered: PendingDelivery[] = [];
    const confirmations = new Map<
      PendingDelivery,
      (log: ReceiptLog) => boolean
    >();
    const standIns = new Map<
      PendingDelivery,
      { address: Address; code: Hex; shadow?: Address; balance?: bigint }[]
    >();
    const markDelivered = (delivery: PendingDelivery) => {
      confirmations.delete(delivery);
      standIns.delete(delivery);
      const at = module.pendingDeliveries.indexOf(delivery);
      if (at === -1) return;
      module.pendingDeliveries.splice(at, 1);
      delivered.push(delivery);
    };
    /** Direct claims without a confirmation event, and their cleanup. */
    const afterClaim = new WeakMap<
      Action,
      { delivery: PendingDelivery; undo: Action[] }
    >();

    const scanAndQueue = async (receipt: {
      logs: readonly unknown[];
      transactionHash?: string;
    }): Promise<void> => {
      const logs = receipt.logs as ReceiptLog[];
      if (module.relayHandlers.length === 0 || logs.length === 0) return;
      const srcChainId = forkManager.active.chainId;
      for (const [delivery, confirms] of confirmations)
        if (delivery.dstChainId === srcChainId && logs.some(confirms))
          markDelivered(delivery);
      for (const log of logs) {
        for (const handler of module.relayHandlers) {
          const events = handler.sourceEvents(srcChainId);
          if (!events.some((event) => matchesSourceEvent(log, event))) {
            continue;
          }
          const parsed = await handler.parse(log, { srcChainId, txLogs: logs });
          if (!parsed) continue;
          module.pendingDeliveries.push({
            handlerId: handler.id,
            srcChainId,
            dstChainId: parsed.dstChainId,
            log,
            txLogs: logs,
            seq: relaySeq++,
            note: parsed.note,
            txHash: receipt.transactionHash?.toLowerCase(),
            claim: parsed.claim,
          });
          if (parsed.dstChainId !== srcChainId)
            entry.say(
              `The ${handler.name ?? handler.id} transfer from ${chainLabel(srcChainId)} to ${chainLabel(parsed.dstChainId)} is on its way` +
                (parsed.note ? ` (${parsed.note})` : "") +
                (parsed.claim ? ", where it has to be claimed" : ""),
            );
        }
      }
      // What happens off-chain on this same chain (a solver filling an
      // order) follows the transaction at once.
      await drainDeliveries(srcChainId);
    };

    const deliveryActions = (
      handler: RelayHandler,
      delivery: PendingDelivery,
      to: Report,
      collected = false,
    ): Promise<Action[]> =>
      handler.buildDelivery(module, delivery.log, {
        srcChainId: delivery.srcChainId,
        dstChainId: delivery.dstChainId,
        txLogs: delivery.txLogs,
        claim: delivery.claim
          ? {
              sequence: delivery.seq,
              collected,
              standIn(...contracts) {
                standIns.set(delivery, contracts);
              },
              confirmedBy(matches) {
                confirmations.set(delivery, matches);
              },
            }
          : undefined,
        report: to,
      });

    module.transferOf = (txHash, handler) => {
      const sent = (d: PendingDelivery) =>
        d.txHash === txHash.toLowerCase() &&
        (handler === undefined || handler === d.handlerId);
      const waiting = module.pendingDeliveries.find(sent);
      const found = waiting ?? delivered.find(sent);
      if (!found) return undefined;
      const { handlerId, srcChainId, dstChainId } = found;
      return {
        handlerId,
        txLogs: found.txLogs,
        srcChainId,
        dstChainId,
        state: !waiting ? "done" : found.claim ? "claimable" : "pending",
        claim: async (to, { collected }) => {
          const handler = module.relayHandlers.find((h) => h.id === handlerId)!;
          const actions = await deliveryActions(handler, found, to, collected);
          const at = actions.findLastIndex(isTransactionAction);
          if (at === -1)
            throw new ErrorException("No claim transaction was prepared");
          const claim = actions[at] as TransactionAction;
          const undo = actions.slice(at + 1);
          if (collected && claim.from)
            throw new ErrorException(
              "An impersonated claim cannot be sent by a batch. Claim it separately.",
            );
          // A direct retry after a reverted batch confirms by its own
          // receipt. It no longer needs the batch's stand-in or event.
          if (claim.from && standIns.delete(found)) confirmations.delete(found);
          for (const action of actions.slice(0, at))
            await execAction(action, { relayScan: false });
          if (!confirmations.has(found) || undo.length)
            afterClaim.set(claim, { delivery: found, undo });
          return [claim];
        },
      };
    };

    const drainDeliveries = async (dstChainId: number): Promise<void> => {
      for (;;) {
        const idx = module.pendingDeliveries.findIndex(
          (d) => d.dstChainId === dstChainId && !d.claim,
        );
        if (idx === -1) return;
        const delivery = module.pendingDeliveries[idx];
        const handler = module.relayHandlers.find(
          (h) => h.id === delivery.handlerId,
        );
        if (!handler)
          throw new ErrorException("No relay handler for a pending transfer");
        if (delivery.srcChainId !== dstChainId)
          entry.say(
            `Delivering the ${handler.name ?? handler.id} transfer from ${chainLabel(delivery.srcChainId)} to ${chainLabel(dstChainId)}`,
          );
        const actions = await deliveryActions(handler, delivery, report);
        // Delivery receipts are deliberately not relay-scanned: a mocked
        // destination leg that emits a watched event must not chain-relay.
        for (const action of actions) {
          await execAction(action, { relayScan: false });
        }
        markDelivered(delivery);
      }
    };

    /** Gives the fork of a chain what its real node has built in. */
    const prepared = new Set<number>();
    const prepareFork = async (forkId: number): Promise<void> => {
      if (prepared.has(forkId)) return;
      prepared.add(forkId);
      if (needsArbSys(forkId, mode))
        await execAction(
          {
            type: "rpc",
            method: `${prefix}_setCode`,
            params: [ARB_SYS, ARB_SYS_BYTECODE],
          },
          { relayScan: false },
        );
    };

    const activateFork = async (dstChainId: number): Promise<void> => {
      const handle = await forkManager.activate(dstChainId);
      // `switch` already rebuilt the interpreter client against the real
      // chain at interpret time — repair it to point at the fork.
      module.context.setClient(handle.publicClient);
      module.activeChainId = dstChainId;
      entry.running(dstChainId, forkManager.tenderlyLinks);
      await prepareFork(dstChainId);
      await drainDeliveries(dstChainId);
      entry.running(dstChainId, forkManager.tenderlyLinks);
    };

    module.visitFork = async (chainId, fn) => {
      const back = forkManager.active.chainId;
      if (chainId !== back && !forkManager.visited(chainId)) return fn();
      const { publicClient } = await forkManager.activate(chainId);
      module.context.setClient(publicClient);
      try {
        return await fn();
      } finally {
        await forkManager.activate(back);
      }
    };

    // ── Virtual admin methods for relay deliveries ───────────────────────

    const readTokenBalance = (token: Address, owner: Address) =>
      forkManager.active.publicClient.readContract({
        address: token,
        abi: BALANCE_OF_ABI,
        functionName: "balanceOf",
        args: [owner],
      }) as Promise<bigint>;

    /** foundry-`deal` style: locate the balance slot by probing, then set it. */
    const dealToken = async (
      token: Address,
      to: Address,
      amountHex: `0x${string}`,
    ): Promise<void> => {
      const amount = BigInt(amountHex);
      const current = await readTokenBalance(token, to);
      if (current === amount) return;
      const value32 = numberToHex(amount, { size: 32 });

      for (let slot = 0; slot < DEAL_MAX_SLOT; slot++) {
        const candidates = [
          // Solidity: keccak256(abi.encode(holder, uint256(slot)))
          keccak256(
            encodeAbiParameters(
              [{ type: "address" }, { type: "uint256" }],
              [to, BigInt(slot)],
            ),
          ),
          // Vyper: keccak256(abi.encode(uint256(slot), holder))
          keccak256(
            encodeAbiParameters(
              [{ type: "uint256" }, { type: "address" }],
              [BigInt(slot), to],
            ),
          ),
        ];
        for (const slotKey of candidates) {
          const prev = await forkManager.active.publicClient.getStorageAt({
            address: token,
            slot: slotKey,
          });
          await execAction(
            {
              type: "rpc",
              method: `${prefix}_setStorageAt`,
              params: [token, slotKey, value32],
            },
            { relayScan: false },
          );
          const balance = await readTokenBalance(token, to).catch(() => null);
          if (balance === amount) return;
          await execAction(
            {
              type: "rpc",
              method: `${prefix}_setStorageAt`,
              params: [token, slotKey, prev ?? numberToHex(0n, { size: 32 })],
            },
            { relayScan: false },
          );
        }
      }
      throw new ErrorException(
        `sim_dealToken: couldn't locate the balance storage slot for token ${token}`,
      );
    };

    const addNativeBalance = async (
      address: Address,
      amountHex: `0x${string}`,
    ): Promise<void> => {
      const balance = await forkManager.active.publicClient.getBalance({
        address,
      });
      await execAction(
        {
          type: "rpc",
          method: `${prefix}_setBalance`,
          params: [address, toHex(balance + BigInt(amountHex))],
        },
        { relayScan: false },
      );
    };

    // ── Fork composers ───────────────────────────────────────────────────
    // A loaded module that stands in for a cross-chain operator (EEZ's
    // composer) prepares a transaction before it is sent: see
    // lib/composer.ts. Only anvil and hardhat keep blocks the composer can
    // fill; elsewhere it is told so through ComposeUnsupported.

    const localNode = mode === "anvil" || mode === "hardhat";

    const forkOf = (handle: typeof forkManager.active): ComposeFork => {
      const rpc = (method: string, params: unknown[]) =>
        handle.publicClient.request({
          method: (method.startsWith("anvil_")
            ? `${prefix}_${method.slice("anvil_".length)}`
            : method) as any,
          params: params as any,
        });
      return {
        chainId: handle.chainId,
        publicClient: handle.publicClient,
        rpc,
        async send(tx) {
          if (!localNode || handle.backend) throw new ComposeUnsupported(mode);
          const gas = tx.gas ?? (await gasFor(handle, tx));
          await coverGas(rpc, tx, gas);
          try {
            const hash = await submit(rpc, tx, gas);
            const receipt = await handle.publicClient.waitForTransactionReceipt(
              { hash },
            );
            return { status: receipt.status, hash };
          } finally {
            await rpc("anvil_stopImpersonatingAccount", [tx.from]);
          }
        },
      };
    };

    /** Send `tx` from its account, impersonated, without waiting. */
    const submit = async (
      rpc: ComposeFork["rpc"],
      tx: ComposeTx & { nonce?: number },
      gas: bigint,
    ): Promise<Hex> => {
      await rpc("anvil_impersonateAccount", [tx.from]);
      return (await rpc("eth_sendTransaction", [
        {
          from: tx.from,
          ...(tx.to && { to: tx.to }),
          data: tx.data ?? "0x",
          value: toHex(tx.value ?? 0n),
          gas: toHex(gas),
          ...(tx.maxFeePerGas !== undefined && {
            maxFeePerGas: toHex(tx.maxFeePerGas),
          }),
          ...(tx.maxPriorityFeePerGas !== undefined && {
            maxPriorityFeePerGas: toHex(tx.maxPriorityFeePerGas),
          }),
          ...(tx.nonce !== undefined && { nonce: toHex(tx.nonce) }),
        },
      ])) as Hex;
    };

    /** The gas the node gives the block it mines next. The latest block can
     *  say another: on a fork just reset it is the chain's own, whose limit
     *  Anvil shows but does not take. */
    const nextGasLimit = async (
      handle: typeof forkManager.active,
    ): Promise<bigint> =>
      (await handle.publicClient.getBlock({ blockTag: "pending" })).gasLimit;

    /** Gas for a composer's own transaction: what the node estimates, with
     *  headroom, or a share of the block when it cannot estimate one. */
    const gasFor = async (
      handle: typeof forkManager.active,
      tx: ComposeTx,
      share = 2n,
    ): Promise<bigint> => {
      try {
        const estimated = await handle.publicClient.estimateGas({
          account: tx.from,
          to: tx.to,
          data: tx.data,
          value: tx.value,
        });
        return (estimated * 125n) / 100n;
      } catch {
        return (await nextGasLimit(handle)) / share;
      }
    };

    /** An operator pays for its own transactions; on a fork, nobody does:
     *  give its sender what the transaction can cost. */
    const coverGas = async (
      rpc: ComposeFork["rpc"],
      tx: ComposeTx,
      gas: bigint,
      balances?: Map<Address, Hex>,
    ): Promise<void> => {
      const [balance, price] = (await Promise.all([
        rpc("eth_getBalance", [tx.from, "latest"]),
        rpc("eth_gasPrice", []),
      ])) as [Hex, Hex];
      const perGas = tx.maxFeePerGas ?? BigInt(price) * 2n;
      const needed = gas * perGas + (tx.value ?? 0n);
      if (BigInt(balance) < needed) {
        const address = tx.from.toLowerCase() as Address;
        if (balances && !balances.has(address)) balances.set(address, balance);
        await rpc("anvil_setBalance", [
          tx.from,
          toHex(BigInt(balance) + needed),
        ]);
      }
    };

    /** `before` priced to land before `tx`: the node fills a block with the
     *  best paid first, and a transaction may name its own fees. */
    const aheadOf = async (
      rpc: ComposeFork["rpc"],
      before: ComposeTx[],
      tx: ComposeTx,
    ): Promise<ComposeTx[]> => {
      if (
        tx.maxFeePerGas === undefined &&
        tx.maxPriorityFeePerGas === undefined
      )
        return before;
      const price = BigInt((await rpc("eth_gasPrice", [])) as Hex);
      const bid =
        price * 2n + (tx.maxFeePerGas ?? 0n) + (tx.maxPriorityFeePerGas ?? 0n);
      return before.map((t, i) => {
        const fee = bid + BigInt(before.length - i);
        return { ...t, maxFeePerGas: fee, maxPriorityFeePerGas: fee };
      });
    };

    /** Mine `txs` in one block; their hashes, in order. A `paid` one has its
     *  gas covered first: an operator's, or any in a trial. When the node
     *  refuses one, those already sent are dropped: the next block is not
     *  theirs. */
    const inOneBlock = async (
      rpc: ComposeFork["rpc"],
      txs: {
        tx: ComposeTx & { nonce?: number };
        gas: bigint;
        paid?: boolean;
      }[],
    ): Promise<Hex[]> => {
      const balances = new Map<Address, Hex>();
      const hashes: Hex[] = [];
      let paused = false;
      try {
        for (const { tx, gas, paid } of txs)
          if (paid) await coverGas(rpc, tx, gas, balances);
        await rpc("evm_setAutomine", [false]);
        paused = true;
        for (const { tx, gas } of txs) hashes.push(await submit(rpc, tx, gas));
        await rpc("evm_mine", []);
      } catch (err) {
        for (const hash of hashes)
          await rpc("anvil_dropTransaction", [hash]).catch(() => {});
        // A rejected submission never used the operator's gas. Preserve
        // its original balance even if several calls needed funding.
        for (const [from, balance] of balances)
          await rpc("anvil_setBalance", [from, balance]);
        throw err;
      } finally {
        if (paused) {
          await rpc("evm_setAutomine", [true]).catch(() => {});
          for (const from of new Set(txs.map(({ tx }) => tx.from)))
            await rpc("anvil_stopImpersonatingAccount", [from]).catch(() => {});
        }
      }
      return hashes;
    };

    /** `kept` collects, for each other chain the composer changes, its
     *  state from before: put back if the transaction does not go through,
     *  as nothing of a cross-chain call stays when it fails. */
    const composeCtx = (kept: Map<number, SavedChain>): ComposeCtx => {
      const home = forkOf(forkManager.active);
      const supported = localNode && !forkManager.active.backend;
      return {
        ...home,
        supported,
        traces: !forkManager.active.backend,
        async trial(before, tx) {
          if (!supported) throw new ComposeUnsupported(mode);
          const handle = forkManager.active;
          const gasLimit = await nextGasLimit(handle);
          // Each one fits its share of the block, whatever gas it came
          // with: they all land in it.
          const share = gasLimit / BigInt(before.length + 1);
          const fit = (gas?: bigint) =>
            gas === undefined || gas > share ? share : gas;
          const snapshot = await home.rpc("evm_snapshot", []);
          const restoreTrial = async () => {
            if ((await home.rpc("evm_revert", [snapshot])) !== true)
              throw new ErrorException(
                "Could not restore the fork after a trial transaction",
              );
          };
          try {
            const hashes = await inOneBlock(home.rpc, [
              ...(await aheadOf(home.rpc, before, tx)).map((t) => ({
                tx: t,
                gas: fit(t.gas),
                paid: true,
              })),
              // Undone with the rest: a share of the block is more gas than
              // it will be sent with, and its sender need not afford it.
              { tx, gas: fit(tx.gas), paid: true },
            ]);
            return (await home.rpc("debug_traceTransaction", [
              hashes[hashes.length - 1],
              { tracer: "callTracer" },
            ])) as CallFrame;
          } finally {
            await restoreTrial();
          }
        },
        async onFork(chainId, fn) {
          if (!supported) throw new ComposeUnsupported(mode);
          const back = forkManager.active.chainId;
          if (chainId === back) return fn(forkOf(forkManager.active));
          if (!kept.has(chainId)) kept.set(chainId, forkManager.saved(chainId));
          const handle = await forkManager.activate(chainId);
          try {
            if (handle.backend) throw new ComposeUnsupported(mode);
            return await fn(forkOf(handle));
          } finally {
            await forkManager.activate(back);
          }
        },
      };
    };

    /** Send `action` after what a composer put before it, in one block. */
    const sendComposed = async (
      before: ComposeTx[],
      tx: ComposeTx & { nonce?: number },
      ctx: ComposeCtx,
      { relayScan }: { relayScan: boolean },
    ): Promise<unknown> => {
      const handle = forkManager.active;
      // A transaction through an operator's entries cannot be estimated on
      // its own: measure it with them, then add headroom.
      const trace = await ctx.trial(before, tx);
      if (trace.error)
        throw new RevertError("Transaction failed.", trace.output);
      // The gas it asks for, or what it used beside them, with headroom.
      const gasLimit = await nextGasLimit(handle);
      const used = BigInt((trace as { gasUsed?: Hex }).gasUsed ?? "0x0");
      const wanted = tx.gas ?? (used * 3n) / 2n + 50_000n;
      const gas = wanted > gasLimit / 2n ? gasLimit / 2n : wanted;
      const share = (gasLimit - gas) / BigInt(Math.max(before.length, 1));
      const hashes = await inOneBlock(ctx.rpc, [
        ...(await aheadOf(ctx.rpc, before, tx)).map((t) => ({
          tx: t,
          gas: t.gas === undefined || t.gas > share ? share : t.gas,
          paid: true,
        })),
        { tx, gas },
      ]);
      const receipts = await Promise.all(
        hashes.map((hash) =>
          handle.publicClient.waitForTransactionReceipt({ hash }),
        ),
      );
      const receipt = receipts[receipts.length - 1];
      if (receipts.slice(0, -1).some((r) => r.status !== "success"))
        throw new ErrorException(
          "a transaction prepared for this one on the fork failed",
        );
      if (receipt.status === "reverted") {
        const frame = (await ctx.rpc("debug_traceTransaction", [
          receipt.transactionHash,
          { tracer: "callTracer" },
        ])) as CallFrame;
        throw new RevertError("Transaction failed.", frame.output);
      }
      if (relayScan && receipt.logs.length > 0) await scanAndQueue(receipt);
      return receipt;
    };

    /** What the loaded composers make of `action`: undefined when none of
     *  them has anything to do with it. */
    const compose = async (
      action: Action,
      { relayScan }: { relayScan: boolean },
    ): Promise<{ result: unknown } | undefined> => {
      if (!isTransactionAction(action)) return undefined;
      const composers = composersOf(module);
      if (composers.length === 0) return undefined;
      const tx: ComposeTx & { nonce?: number } = {
        from: (action.from || (await module.getConnectedAccount())) as Address,
        to: action.to,
        data: action.data,
        value: action.value,
        gas: action.gas,
        maxFeePerGas: action.maxFeePerGas,
        maxPriorityFeePerGas: action.maxPriorityFeePerGas,
        ...(action.nonce !== undefined && { nonce: Number(action.nonce) }),
      };
      const kept = new Map<number, SavedChain>();
      const ctx = composeCtx(kept);
      try {
        for (const composer of composers) {
          const before = await composer.compose(tx, ctx);
          if (before)
            return {
              result: await sendComposed(before, tx, ctx, { relayScan }),
            };
        }
        return undefined;
      } catch (err) {
        for (const [chainId, saved] of kept)
          forkManager.restore(chainId, saved);
        throw err;
      }
    };

    /** Why a transaction sent as it is failed, when a composer knows its
     *  revert as that of one it had to prepare, and could not see before. */
    const composerReason = (err: unknown): Error | undefined => {
      const data = err instanceof RevertError ? err.revertData : undefined;
      if (!data) return undefined;
      for (const composer of composersOf(module)) {
        const reason = composer.explain?.(data, forkManager.active.chainId);
        if (reason) return new ErrorException(reason);
      }
      return undefined;
    };

    // ── Action execution ─────────────────────────────────────────────────

    const execAction = async (
      action: Action,
      options: { relayScan: boolean },
    ): Promise<unknown> => {
      const receipt = await executeOnFork(action, options);
      // Relays and impersonated claims can bypass the host interpreter.
      // Verify them before committing the delivery to the fork's history.
      if (isTransactionAction(action) && action.receiptCheck)
        checkReceiptEvents(action.receiptCheck, receipt);
      return receipt;
    };

    const executeOnFork = async (
      action: Action,
      { relayScan }: { relayScan: boolean },
    ): Promise<unknown> => {
      if (module.context.signal?.aborted) {
        throw new ErrorException("Execution cancelled");
      }
      if (isWalletAction(action)) {
        if (action.method !== "wallet_switchEthereumChain") {
          throw new ErrorException(
            `can't handle wallet action ${action.method} inside a fork command`,
          );
        }
        const target = (action.params as { chainId?: string | number }[])?.[0]
          ?.chainId;
        const dstChainId = Number(target);
        if (!Number.isInteger(dstChainId) || dstChainId <= 0) {
          throw new ErrorException(
            `invalid switch target inside fork: ${String(target)}`,
          );
        }
        await activateFork(dstChainId);
        return undefined;
      }

      if (isTerminalAction(action) && action.command === "wait") {
        // Real-time waits are simulated by warping the fork's clock instead
        // of sleeping.
        const seconds = BigInt(Number(action.args.seconds ?? 0));
        entry.say(
          `Moved the fork's clock ${timeText(Number(seconds))} forward`,
        );
        for (const rpcAction of buildWaitActions(module, seconds)) {
          await execAction(rpcAction, { relayScan: false });
        }
        return undefined;
      }

      if (isSmartBatchAction(action)) {
        const { prepareSmartAccountSimulation } = await import(
          "@evmcrispr/sdk/onchain/compiler"
        );
        const transaction = await prepareSmartAccountSimulation(
          forkManager.active.publicClient,
          action.plan,
        );
        return execAction(transaction, { relayScan });
      }

      if (isTransactionAction(action) && action.operation === 1) {
        return execDelegatecall(action, { relayScan });
      }

      if (isBatchedAction(action)) {
        // A wallet batch is calls only: one that asks for a delegatecall
        // would otherwise run it as a call.
        if (action.actions.some((a) => a.operation === 1)) {
          throw new ErrorException(
            "a batch cannot delegatecall: only a Safe block can",
          );
        }
        // Simulate an EIP-5792 batch the way wallets fulfill it: an EIP-7702
        // delegation on the sender EOA plus a single self-call executing all
        // batched calls atomically through the delegate.
        const publicClient = forkManager.active.publicClient;
        const sender = action.from;
        const senderCode = await publicClient.getCode({ address: sender });
        const existingDelegate = detectDelegation(senderCode);

        if (senderCode && senderCode !== "0x" && !existingDelegate) {
          throw new ErrorException(
            `can't simulate batch from ${sender}: account has contract code that is not an EIP-7702 delegation`,
          );
        }

        if (!existingDelegate) {
          // Seed the delegate contract on forks of chains where it isn't deployed
          const delegatorCode = await publicClient.getCode({
            address: DELEGATOR_ADDRESS,
          });
          if (!delegatorCode || delegatorCode === "0x") {
            await execAction(
              {
                type: "rpc",
                method: `${prefix}_setCode`,
                params: [DELEGATOR_ADDRESS, DELEGATOR_BYTECODE],
              },
              { relayScan: false },
            );
          }
          // Install the delegation designator on the EOA — the same code an
          // actual type-4 (EIP-7702) transaction would set.
          await execAction(
            {
              type: "rpc",
              method: `${prefix}_setCode`,
              params: [sender, delegationDesignator(DELEGATOR_ADDRESS)],
            },
            { relayScan: false },
          );
          entry.say(
            `Installed an EIP-7702 delegation to ${DELEGATOR_ADDRESS} on ${sender} to run the batch`,
          );
        }

        return execAction(
          {
            from: sender,
            to: sender,
            data: encodeBatchExecute(action.actions),
            chainId: action.chainId,
          },
          { relayScan },
        );
      }

      if (isRpcAction(action)) {
        // Virtual admin methods available to relay deliveries.
        if (action.method === "sim_dealToken") {
          const [token, to, amountHex] = action.params as [
            Address,
            Address,
            `0x${string}`,
          ];
          await dealToken(token, to, amountHex);
          return undefined;
        }
        if (action.method === "sim_addNativeBalance") {
          const [address, amountHex] = action.params as [
            Address,
            `0x${string}`,
          ];
          await addNativeBalance(address, amountHex);
          return undefined;
        }
        // A module that writes fork storage does not know the backend.
        if (action.method === "sim_setStorageAt")
          return execAction(
            { ...action, method: `${prefix}_setStorageAt` },
            { relayScan: false },
          );
        if (
          action.method === "evm_increaseTime" &&
          (mode === "anvil" || mode === "hardhat")
        ) {
          forkManager.noteTimeWarp();
        }
      }

      const composed = await compose(action, { relayScan });
      if (composed) return composed.result;
      if (isTransactionAction(action) && action.readOnly)
        return checkReadOnlyAssertion(forkManager.active.publicClient, action);

      const backend = forkManager.active.backend;
      if (backend) {
        let resolved = action;
        if (isTransactionAction(resolved) && !resolved.from) {
          resolved = { ...resolved, from: await module.getConnectedAccount() };
        }
        const receipt = await backend.handleAction(resolved).catch((err) => {
          throw composerReason(err) ?? err;
        });
        if (relayScan && receipt?.logs?.length) {
          await scanAndQueue(receipt);
        }
        return receipt;
      }

      if (isRpcAction(action)) {
        const result = await forkManager.active.walletClient!.request({
          method: action.method as any,
          params: action.params as any,
        });
        // The hash of a signed transaction, which the sender waits for.
        if (action.method === "eth_sendRawTransaction") return result;
      } else if (isTransactionAction(action)) {
        const sender = action.from || (await module.getConnectedAccount());

        return withImpersonation(sender, async () => {
          const { publicClient, walletClient } = forkManager.active;
          // The node estimates against the current timestamp, but mining
          // advances it; time-dependent contracts (interest accrual...) can
          // then consume more gas than estimated and die on an opaque inner
          // out-of-gas. Estimate ourselves and add headroom.
          let gas = action.gas;
          if (gas === undefined) {
            try {
              const estimated = await publicClient.estimateGas({
                account: sender as `0x${string}`,
                to: action.to,
                data: action.data,
                value: action.value,
              });
              gas = (estimated * 125n) / 100n;
            } catch (error) {
              // Some Anvil builds dispatch ArbSys as a native precompile
              // even after setCode. Sending then hides the estimate failure
              // behind a misleading insufficient-funds error.
              if (
                mode === "anvil" &&
                needsArbSys(forkManager.active.chainId, mode) &&
                action.to?.toLowerCase() === ARB_SYS &&
                error instanceof Error &&
                /\bPrecompileError\b/.test(error.message)
              )
                throw new ErrorException(
                  "This Anvil build rejected the simulated ArbSys call. Use sim:fork --using revm or --using ethereumjs for Arbitrum withdrawals.",
                );
              // Let the node estimate and surface its own error instead.
            }
          }
          const tx = await walletClient!.request({
            method: "eth_sendTransaction",
            params: [
              {
                to: action.to,
                data: action.data,
                from: sender,
                value: toHex(action.value || 0n),
                ...(gas !== undefined && { gas: toHex(gas) }),
                ...(action.maxFeePerGas !== undefined && {
                  maxFeePerGas: toHex(action.maxFeePerGas),
                }),
                ...(action.maxPriorityFeePerGas !== undefined && {
                  maxPriorityFeePerGas: toHex(action.maxPriorityFeePerGas),
                }),
                ...(action.nonce !== undefined && {
                  nonce: toHex(action.nonce),
                }),
              },
            ],
          });
          const receipt = await publicClient.waitForTransactionReceipt({
            hash: tx,
          });
          if (receipt.status === "reverted") {
            // Replay via eth_call to extract revert data
            let revertData: `0x${string}` | undefined;
            try {
              await publicClient.call({
                to: action.to,
                data: action.data,
                account: sender as `0x${string}`,
                value: action.value,
                gas: action.gas,
                blockNumber: receipt.blockNumber,
              });
            } catch (callErr: any) {
              if (
                callErr?.data &&
                typeof callErr.data === "string" &&
                callErr.data.startsWith("0x")
              ) {
                revertData = callErr.data as `0x${string}`;
              } else if (callErr?.walk) {
                callErr.walk((inner: any) => {
                  if (
                    !revertData &&
                    inner?.data &&
                    typeof inner.data === "string" &&
                    inner.data.startsWith("0x")
                  ) {
                    revertData = inner.data as `0x${string}`;
                  }
                });
              }
            }
            throw new RevertError(`Transaction failed.`, revertData);
          }
          if (relayScan && receipt.logs.length > 0) {
            await scanAndQueue(receipt);
          }
          return receipt;
        });
      }
      // Terminal actions (and rpc actions, handled above) produce no result.
      return undefined;
    };

    const setCode = (address: Address, code: `0x${string}`) =>
      execAction(
        { type: "rpc", method: `${prefix}_setCode`, params: [address, code] },
        { relayScan: false },
      );

    // Claims can be wrapped in another transaction. Keep the stand-in
    // available until the destination event confirms delivery, restoring
    // the fork's own code after each transaction, including reverts.
    const withStandIns = async (action: Action) => {
      if (
        !standIns.size ||
        !(
          isTransactionAction(action) ||
          isBatchedAction(action) ||
          isSmartBatchAction(action)
        )
      )
        return execAction(action, { relayScan: true });
      const { chainId, publicClient } = forkManager.active;
      const restore = new Map<Address, Hex>();
      const balances = new Map<Address, bigint>();
      const setBalance = (address: Address, value: bigint) =>
        execAction(
          {
            type: "rpc",
            method: `${prefix}_setBalance`,
            params: [address, toHex(value)],
          },
          { relayScan: false },
        );
      try {
        for (const [delivery, contracts] of standIns) {
          if (delivery.dstChainId !== chainId) continue;
          for (const { address, code, shadow, balance } of contracts) {
            if (restore.has(address)) continue;
            const own = (await publicClient.getCode({ address })) ?? "0x";
            if (shadow) {
              restore.set(
                shadow,
                (await publicClient.getCode({ address: shadow })) ?? "0x",
              );
              await setCode(shadow, own);
            }
            restore.set(address, own);
            await setCode(address, code);
            if (balance !== undefined) {
              balances.set(address, await publicClient.getBalance({ address }));
              await setBalance(address, balance);
            }
          }
        }
        return await execAction(action, { relayScan: true });
      } finally {
        for (const [address, code] of [...restore].reverse())
          await setCode(address, code);
        for (const [address, balance] of balances)
          await setBalance(address, balance);
      }
    };

    /** A delegatecall from the sender, through `delegatecallStub` (see
     *  lib/delegatecall.ts): the sender's code is swapped for the stub
     *  for one self-call and put back whatever that call does. */
    const execDelegatecall = async (
      action: TransactionAction,
      { relayScan }: { relayScan: boolean },
    ): Promise<unknown> => {
      if (!action.to) {
        throw new ErrorException("a delegatecall needs a target");
      }
      if (action.value) {
        throw new ErrorException("a delegatecall cannot send value");
      }
      const sender = (action.from ||
        (await module.getConnectedAccount())) as Address;
      const { publicClient } = forkManager.active;
      const own = await publicClient.getCode({ address: sender });
      if (!own || own === "0x") {
        throw new ErrorException(
          `can't delegatecall from ${sender}: only a contract account (a Safe) can`,
        );
      }
      // The usual parking address can itself be the library or hold code
      // reached by a callback. Never replace that code, even temporarily.
      let shadow = DELEGATECALL_SHADOW;
      for (let attempt = 0; ; attempt++) {
        if (attempt === 8)
          throw new ErrorException("no free address for the delegatecall stub");
        if (shadow.toLowerCase() !== action.to.toLowerCase()) {
          const code = await publicClient.getCode({ address: shadow });
          if (!code || code === "0x") break;
        }
        shadow = slice(keccak256(shadow), 12);
      }
      await setCode(shadow, own);
      try {
        await setCode(sender, delegatecallStub(shadow));
        const { operation: _, ...call } = action;
        return await execAction(
          {
            ...call,
            from: sender,
            to: sender,
            data: delegatecallData(action.to, action.data),
          },
          { relayScan },
        );
      } finally {
        try {
          await setCode(sender, own);
        } finally {
          await setCode(shadow, "0x");
        }
      }
    };

    const simulateAction = async (action: Action) => {
      const after = afterClaim.get(action);
      afterClaim.delete(action);
      const receipt = await withStandIns(action).finally(async () => {
        for (const undo of after?.undo ?? [])
          await execAction(undo, { relayScan: false });
      });
      if (after && !confirmations.has(after.delivery))
        markDelivered(after.delivery);
      if (
        suggest &&
        executor &&
        module.activeChainId === chainId &&
        receipt &&
        !untraced
      ) {
        const r = receipt as {
          balanceChanges?: BalanceChange[];
          transactionHash?: `0x${string}`;
        };
        let changes = r.balanceChanges;
        if (!changes && r.transactionHash) {
          const client = forkManager.active.publicClient;
          miner ??= client
            .getBlock()
            .then((b) => b.miner)
            .catch(() => undefined);
          changes = await tracedBalanceChanges(
            client,
            r.transactionHash,
            await miner,
          );
        }
        if (changes) foldBalanceChanges(nativeChanges, changes);
        else
          untraced = `Suggested assertions need every transaction's balance changes, and the ${mode} node did not answer debug_traceTransaction with the prestate tracer. Simulate with ethereumjs, revm, anvil or hardhat to get them.`;
      }
      // Only the chain the fork started on: a destination's logs belong to
      // another run.
      if (suggest && module.activeChainId === chainId) {
        const logs = (receipt as { logs?: ReceiptLog[] } | undefined)?.logs;
        if (logs?.length) runLogs.push(...logs);
        // What a delegatecall may have changed in its account emits
        // nothing, so the suggestions are told it happened.
        if (isTransactionAction(action) && action.operation === 1 && action.to)
          runLogs.push(
            delegatecallSuggestionLog(
              (action.from || (await module.getConnectedAccount())) as Address,
              action.to,
            ),
          );
        const { gasUsed, effectiveGasPrice } = (receipt ?? {}) as {
          gasUsed?: bigint | number;
          effectiveGasPrice?: bigint;
        };
        if (gasUsed !== undefined) {
          runGas.used += BigInt(gasUsed);
          runGas.paid += BigInt(gasUsed) * (effectiveGasPrice ?? 0n);
        }
      }
      return receipt;
    };

    // Nonces reserved for CREATE deployments belong to one side of the fork:
    // those queued before it have not happened on it, and those made on it
    // never happen outside, where they would shift every later address.
    const { nonces } = module;
    const outerNonces = { ...nonces };
    const setNonces = (next: Record<string, number>) => {
      for (const key of Object.keys(nonces)) delete nonces[key];
      Object.assign(nonces, next);
    };
    setNonces({});

    try {
      await prepareFork(chainId);
      await interpretNode(blockExpressionNode, {
        actionCallback: simulateAction,
        simulation: true,
      });
      if (suggest && module.activeChainId === chainId) {
        try {
          if (untraced) throw new SuggestionsError(untraced);
          const { suggestFromRun } = await import("../lib/suggest");
          const found = executor
            ? await suggestFromRun(module, {
                client: forkManager.active.publicClient,
                chainId,
                logs: runLogs,
                executor,
                payer,
                nativeBefore,
                nativeChanges,
                gas: runGas,
                tolerance: suggest.tolerance,
                exact: suggest.exact,
              })
            : { suggestions: [], truncated: false };
          suggest.report(found.suggestions, { truncated: found.truncated });
        } catch (err) {
          // The run succeeded; that it could not be read back for
          // suggestions does not change that, but suggestions without
          // their guarantees are not given: the run says why instead.
          suggest.report([], {
            error:
              err instanceof SuggestionsError
                ? err.message
                : `Suggested assertions could not be read back from the run: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }
      entry.ended(module.pendingDeliveries);
    } catch (err) {
      entry.stopped(err, module.pendingDeliveries);
      throw err;
    } finally {
      module.pendingDeliveries.length = 0;
      module.mode = null;
      module.activeChainId = null;
      module.visitFork = null;
      module.transferOf = null;
      module.relayHandlers.length = 0;
      // Simulated off-chain effects (recorded by commands that skipped a
      // real API write) must not outlive the fork.
      module.context.offchain.clear();
      setNonces(outerNonces);
      // Entries opened in the fork follow simulated actions: they end
      // with it, not with the script.
      await module.context.endSimulatedBoxes?.("Simulation ended");
      // Restore the pre-fork chain so the rest of the script doesn't see the
      // simulated client. `previousChainId` was captured at the top of
      // `run()` from the script's chain at fork-entry time (preserves any
      // preceding `switch` the script performed, whatever --on forked).
      // `switchChainId` rebuilds the client from the configured transports
      // for that chain.
      module.context.switchChainId(previousChainId);
      module.context.setConnectedAccount(previousAccount);
    }
  },
});
