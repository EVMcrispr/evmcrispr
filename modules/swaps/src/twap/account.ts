import {
  buildSafeTx,
  encodeExecTransaction,
  encodeSafeDeployment,
  predictSafeAddress,
  preValidatedSignature,
  safeDeployment,
  safeFactoryAbi,
  safeInitializer,
} from "@evmcrispr/module-safe/transactions";
import type { Module, TransactionAction } from "@evmcrispr/sdk";
import {
  ErrorException,
  tokenAmountFormatter,
  tokenLabel,
} from "@evmcrispr/sdk";
import type { Address, Block, Hex, PublicClient } from "viem";
import {
  ContractFunctionExecutionError,
  decodeAbiParameters,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  isAddressEqual,
  keccak256,
  parseAbi,
  parseAbiParameters,
  sliceHex,
  stringToHex,
  zeroAddress,
  zeroHash,
} from "viem";
import type Swaps from "..";
import { COW_VAULT_RELAYER } from "../venues/lib/cowApi";
import {
  COMPOSABLE_COW,
  COW_FALLBACK,
  cowAbi,
  decodeSchedule,
  orderHash,
  readOrderState,
  requireCode,
  TIMESTAMP_FACTORY,
} from "./cow";
import { birthBlock, pagedLogs } from "./logs";
import type { ConditionalOrderParams, TwapReference } from "./types";

// Safe v1.5.0 SafeProxy runtime, from @safe-global/safe-smart-account's
// artifact.
const PROXY_RUNTIME: Hex =
  "0x608060405260005463a619486e60003560e01c14156024578060601b606c5260206060f35b3660008037600080366000845af43d6000803e806040573d6000fd5b3d6000f3fea2646970667358221220e61834ebd2d8cd909d362bf67c47ef58fd665df38e6dd036ce65611101d072e964736f6c63430007060033";
const SENTINEL = "0x0000000000000000000000000000000000000001";
const FALLBACK_SLOT = keccak256(
  stringToHex("fallback_manager.handler.address"),
);
const GUARD_SLOT = keccak256(stringToHex("guard_manager.guard.address"));
const ACCOUNT_NAMESPACE = keccak256(
  stringToHex("evmcrispr:swaps:twap-safe:v1"),
);
const MAX_ACCOUNT_SLOTS = 32;

export const accountAbi = parseAbi([
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
  "function getModulesPaginated(address start, uint256 pageSize) view returns (address[] array, address next)",
  "function nonce() view returns (uint256)",
  "function setDomainVerifier(bytes32 domainSeparator, address verifier)",
  "function domainVerifiers(address safe, bytes32 domainSeparator) view returns (address)",
  "event SafeMultiSigTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures, bytes additionalInfo)",
  "function setFallbackHandler(address handler)",
]);
const multiSendAbi = parseAbi(["function multiSend(bytes transactions)"]);

export interface AccountPlan {
  account: Address;
  slot: number;
  nonce: bigint;
  deploy: TransactionAction[];
  configure: TransactionAction[];
}

export function accountSalt(
  chainId: number,
  controller: Address,
  slot: number,
): bigint {
  return BigInt(
    keccak256(
      encodeAbiParameters(
        parseAbiParameters("bytes32, uint256, address, uint256"),
        [ACCOUNT_NAMESPACE, BigInt(chainId), controller, BigInt(slot)],
      ),
    ),
  );
}

async function prediction(module: Module, controller: Address, slot: number) {
  const deployment = safeDeployment(await module.getChainId());
  const client = await module.getClient();
  const initializer = safeInitializer([controller], 1n, COW_FALLBACK);
  const creationCode = await client.readContract({
    address: deployment.proxyFactory,
    abi: safeFactoryAbi,
    functionName: "proxyCreationCode",
  });
  const salt = accountSalt(await module.getChainId(), controller, slot);
  return {
    deployment,
    initializer,
    salt,
    address: predictSafeAddress(deployment, creationCode, initializer, salt),
  };
}

/** Whether `address` is a Safe: it has code and answers the owner reads
 * every Safe version has. An Aragon Agent or a timelock does not. */
export async function isSafeAccount(
  client: PublicClient,
  address: Address,
): Promise<boolean> {
  const code = await client.getCode({ address });
  if (!code || code === "0x") return false;
  try {
    await Promise.all([
      client.readContract({
        address,
        abi: accountAbi,
        functionName: "getOwners",
      }),
      client.readContract({
        address,
        abi: accountAbi,
        functionName: "getThreshold",
      }),
    ]);
    return true;
  } catch (error) {
    if (error instanceof ContractFunctionExecutionError) return false;
    throw error;
  }
}

/** An order its controller's own Safe registered: nothing was deployed for
 * it and its tokens never left the Safe. */
export const selfOwned = (ref: Pick<TwapReference, "account" | "controller">) =>
  isAddressEqual(ref.account, ref.controller);

/**
 * What a Safe needs before it can own a TWAP itself: CoW's
 * ExtensibleFallbackHandler, which answers the order signatures, with
 * ComposableCoW as the verifier of CoW's domain; then, unless the vault
 * relayer's allowance already covers it, an approve of exactly what this
 * run's orders of the Safe sell. Calls already planned in this run are not
 * repeated; `commit` records these once the order's actions are final.
 */
export async function prepareOwnSafe(
  module: Swaps,
  safe: Address,
  token: Address,
  total: bigint,
): Promise<{ calls: TransactionAction[]; commit: () => void }> {
  const client = await module.getClient();
  let reserved = module.twapReservations.get(client);
  if (!reserved) {
    reserved = new Set();
    module.twapReservations.set(client, reserved);
  }
  const block = await client.getBlock();
  const blockNumber = block.number;
  const [fallback, domain, allowance] = await Promise.all([
    client.getStorageAt({ address: safe, slot: FALLBACK_SLOT, blockNumber }),
    client.readContract({
      address: COMPOSABLE_COW,
      abi: cowAbi,
      functionName: "domainSeparator",
      blockNumber,
    }),
    client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "allowance",
      args: [safe, COW_VAULT_RELAYER],
      blockNumber,
    }),
  ]);
  const calls: TransactionAction[] = [];
  const configured = `${safe.toLowerCase()}:configured`;
  if (!reserved.has(configured)) {
    const handler = storageAddress(fallback);
    const extensible = isAddressEqual(handler, COW_FALLBACK);
    const verifier = extensible
      ? await client.readContract({
          address: COW_FALLBACK,
          abi: accountAbi,
          functionName: "domainVerifiers",
          args: [safe, domain],
          blockNumber,
        })
      : zeroAddress;
    if (
      !isAddressEqual(verifier, zeroAddress) &&
      !isAddressEqual(verifier, COMPOSABLE_COW)
    )
      throw new ErrorException(
        `Safe ${safe} verifies CoW signatures with ${verifier}, not ComposableCoW; a TWAP would replace it`,
      );
    if (!extensible) {
      calls.push({
        to: safe,
        data: encodeFunctionData({
          abi: accountAbi,
          functionName: "setFallbackHandler",
          args: [COW_FALLBACK],
        }),
      });
    }
    if (isAddressEqual(verifier, zeroAddress))
      calls.push({
        to: safe,
        data: encodeFunctionData({
          abi: accountAbi,
          functionName: "setDomainVerifier",
          args: [domain, COMPOSABLE_COW],
        }),
      });
    reserved.add(configured);
  }
  // The relayer's allowance is shared by every CoW order of the Safe. As
  // CoW Swap does, one that covers what this run's orders sell is left
  // alone, and a short one is set to exactly that, not raised on top of
  // what was there: a leftover allowance is not kept alive by every order.
  const key = `${safe.toLowerCase()}:allowance:${token.toLowerCase()}`;
  const planned = module.twapAllowances.get(client)?.get(key) ?? {
    allowance,
    needed: 0n,
  };
  const needed = planned.needed + total;
  const covered = planned.allowance >= needed;
  let replaced: string | undefined;
  if (!covered) {
    // USDT-style tokens refuse to change one nonzero allowance to another.
    if (planned.allowance > 0n) calls.push(approveCall(token, 0n));
    calls.push(approveCall(token, needed));
    // What the chain allowed beyond this run's orders, which may belong to
    // an order of the Safe this script does not know.
    const leftover = planned.allowance - planned.needed;
    if (leftover > 0n) {
      const fmt = await tokenAmountFormatter(module, token);
      const symbol = await tokenLabel(module, token);
      replaced = `${safe} allowed CoW's vault relayer ${fmt(allowance)}; this TWAP sets that allowance to ${fmt(needed)}, so another CoW order of the Safe selling ${symbol} may no longer fill.`;
    }
  }
  // Recorded only once the order's actions are returned: an order refused
  // after this (and skipped by a capture) leaves the next one its setup.
  const commit = () => {
    reserved.add(configured);
    const allowances = module.twapAllowances.get(client) ?? new Map();
    module.twapAllowances.set(client, allowances);
    allowances.set(key, {
      allowance: covered ? planned.allowance : needed,
      needed,
    });
    if (replaced) module.context.log(replaced);
  };
  return { calls, commit };
}

const approveCall = (token: Address, amount: bigint): TransactionAction => ({
  to: token,
  data: encodeFunctionData({
    abi: erc20Abi,
    functionName: "approve",
    args: [COW_VAULT_RELAYER, amount],
  }),
});

/** The controller and slot an execution Safe was derived from, checked
 * against every current owner so an added owner does not hide it. A Safe
 * that is none of these owns its orders itself: slot `null`. */
export async function locateAccount(
  client: PublicClient,
  chainId: number,
  account: Address,
): Promise<{ controller: Address; slot: number | null }> {
  const deployment = safeDeployment(chainId);
  const notOurs = new ErrorException(
    `TWAP account ${account} was not created by swaps:twap`,
  );
  const [owners, creationCode] = await Promise.all([
    client
      .readContract({
        address: account,
        abi: accountAbi,
        functionName: "getOwners",
      })
      // Not a Safe at all, e.g. the CoW Shed proxy of a CoW Swap EOA TWAP.
      .catch((error) => {
        if (error instanceof ContractFunctionExecutionError) throw notOurs;
        throw error;
      }),
    client.readContract({
      address: deployment.proxyFactory,
      abi: safeFactoryAbi,
      functionName: "proxyCreationCode",
    }),
  ]);
  for (const owner of owners) {
    const initializer = safeInitializer([owner], 1n, COW_FALLBACK);
    for (let slot = 0; slot < MAX_ACCOUNT_SLOTS; slot++) {
      const predicted = predictSafeAddress(
        deployment,
        creationCode,
        initializer,
        accountSalt(chainId, owner, slot),
      );
      if (isAddressEqual(predicted, account))
        return { controller: owner, slot };
    }
  }
  return { controller: account, slot: null };
}

const storageAddress = (value: Hex | undefined): Address =>
  getAddress(sliceHex(value ?? zeroHash, 12));

/** The storage and calls are read at one block, not a mix of chain heads. */
export async function inspectAccount(
  client: PublicClient,
  account: Address,
  controller: Address,
  chainId: number,
  blockNumber: bigint,
) {
  const deployment = safeDeployment(chainId);
  const [
    code,
    singleton,
    fallback,
    guard,
    owners,
    threshold,
    modules,
    nonce,
    domain,
    root,
    swapGuard,
  ] = await Promise.all([
    client.getCode({ address: account, blockNumber }),
    client.getStorageAt({ address: account, slot: zeroHash, blockNumber }),
    client.getStorageAt({ address: account, slot: FALLBACK_SLOT, blockNumber }),
    client.getStorageAt({ address: account, slot: GUARD_SLOT, blockNumber }),
    client.readContract({
      address: account,
      abi: accountAbi,
      functionName: "getOwners",
      blockNumber,
    }),
    client.readContract({
      address: account,
      abi: accountAbi,
      functionName: "getThreshold",
      blockNumber,
    }),
    client.readContract({
      address: account,
      abi: accountAbi,
      functionName: "getModulesPaginated",
      args: [SENTINEL, 1n],
      blockNumber,
    }),
    client.readContract({
      address: account,
      abi: accountAbi,
      functionName: "nonce",
      blockNumber,
    }),
    client.readContract({
      address: COMPOSABLE_COW,
      abi: cowAbi,
      functionName: "domainSeparator",
      blockNumber,
    }),
    client.readContract({
      address: COMPOSABLE_COW,
      abi: cowAbi,
      functionName: "roots",
      args: [account],
      blockNumber,
    }),
    client.readContract({
      address: COMPOSABLE_COW,
      abi: cowAbi,
      functionName: "swapGuards",
      args: [account],
      blockNumber,
    }),
  ]);
  const verifier = await client.readContract({
    address: COW_FALLBACK,
    abi: accountAbi,
    functionName: "domainVerifiers",
    args: [account, domain],
    blockNumber,
  });
  if (
    code?.toLowerCase() !== PROXY_RUNTIME ||
    !isAddressEqual(storageAddress(singleton), deployment.l2Singleton) ||
    !isAddressEqual(storageAddress(fallback), COW_FALLBACK) ||
    !isAddressEqual(storageAddress(guard), zeroAddress) ||
    owners.length !== 1 ||
    !isAddressEqual(owners[0], controller) ||
    threshold !== 1n ||
    modules[0].length !== 0 ||
    !isAddressEqual(modules[1], SENTINEL) ||
    root !== zeroHash ||
    !isAddressEqual(swapGuard, zeroAddress) ||
    !(
      isAddressEqual(verifier, COMPOSABLE_COW) ||
      (nonce === 0n && isAddressEqual(verifier, zeroAddress))
    )
  ) {
    throw new ErrorException("TWAP Safe configuration is incompatible");
  }
  return { nonce, domain, configure: isAddressEqual(verifier, zeroAddress) };
}

/** Decode only call-only MultiSend. Unknown delegatecalls disqualify reuse. */
export function unpackAccountCalls(
  to: Address,
  data: Hex,
  operation: number,
  chainId: number,
): TransactionAction[] {
  if (operation === 0) return [{ to, data }];
  if (
    operation !== 1 ||
    !isAddressEqual(to, safeDeployment(chainId).multiSendCallOnly)
  )
    throw new Error("Unknown Safe delegatecall");
  const decoded = decodeFunctionData({ abi: multiSendAbi, data });
  const packed = decoded.args[0];
  const result: TransactionAction[] = [];
  let offset = 0;
  const length = (packed.length - 2) / 2;
  while (offset < length) {
    if (
      offset + 85 > length ||
      BigInt(sliceHex(packed, offset, offset + 1)) !== 0n
    )
      throw new Error("Invalid MultiSend");
    const value = BigInt(sliceHex(packed, offset + 21, offset + 53));
    const dataLength = BigInt(sliceHex(packed, offset + 53, offset + 85));
    if (value !== 0n || dataLength > BigInt(length - offset - 85))
      throw new Error("Invalid MultiSend value/length");
    const end = offset + 85 + Number(dataLength);
    result.push({
      to: getAddress(sliceHex(packed, offset + 1, offset + 21)),
      data: dataLength === 0n ? "0x" : sliceHex(packed, offset + 85, end),
    });
    offset = end;
  }
  return result;
}

/** Archive access is needed to prove where history begins. If unavailable,
 * the caller skips reuse instead of assuming an empty order history. */
export async function accountHistory(
  client: PublicClient,
  account: Address,
  controller: Address,
  chainId: number,
  nonce: bigint,
  head: bigint,
) {
  if (nonce === 0n) return [];
  const fromBlock = await birthBlock(client, account, head);
  const [executionPage, creationPage] = await Promise.all([
    pagedLogs(
      (fromBlock, toBlock) =>
        client.getLogs({
          address: account,
          event: accountAbi[6],
          fromBlock,
          toBlock,
          strict: true,
        }),
      fromBlock,
      head,
    ),
    pagedLogs(
      (fromBlock, toBlock) =>
        client.getLogs({
          address: COMPOSABLE_COW,
          event: cowAbi[8],
          args: { owner: account },
          fromBlock,
          toBlock,
          strict: true,
        }),
      fromBlock,
      head,
    ),
  ]);
  if (!executionPage.complete || !creationPage.complete)
    throw new Error("Incomplete Safe execution history");
  const executions = executionPage.logs;
  const creations = creationPage.logs;
  if (BigInt(executions.length) !== nonce)
    throw new Error("Incomplete Safe execution history");
  const orders: ConditionalOrderParams[] = [];
  const tokenCalls: TransactionAction[] = [];
  const removed: Hex[] = [];
  const domain = await client.readContract({
    address: COMPOSABLE_COW,
    abi: cowAbi,
    functionName: "domainSeparator",
    blockNumber: head,
  });
  let creationIndex = 0;
  for (let i = 0; i < executions.length; i++) {
    const execution = executions[i];
    const tx = execution.args;
    const [seenNonce, sender, threshold] = decodeAbiParameters(
      parseAbiParameters("uint256, address, uint256"),
      tx.additionalInfo,
    );
    if (
      seenNonce !== BigInt(i) ||
      !isAddressEqual(sender, controller) ||
      threshold !== 1n ||
      tx.value !== 0n ||
      tx.gasPrice !== 0n ||
      tx.safeTxGas !== 0n ||
      tx.baseGas !== 0n
    )
      throw new Error("Unrecognized Safe execution");
    for (const call of unpackAccountCalls(
      tx.to,
      tx.data,
      tx.operation,
      chainId,
    )) {
      if (isAddressEqual(call.to!, COMPOSABLE_COW)) {
        const decoded = decodeFunctionData({ abi: cowAbi, data: call.data! });
        if (decoded.functionName === "remove") {
          removed.push(decoded.args[0]);
          continue;
        }
        if (
          decoded.functionName !== "create" &&
          decoded.functionName !== "createWithContext"
        )
          throw new Error("Unrecognized CoW action");
        const params = decoded.args[0];
        if (
          (decoded.functionName === "create" && !decoded.args[1]) ||
          (decoded.functionName === "createWithContext" &&
            (!decoded.args[3] ||
              !isAddressEqual(decoded.args[1], TIMESTAMP_FACTORY) ||
              decoded.args[2] !== "0x"))
        )
          throw new Error("Private or custom conditional order");
        decodeSchedule(params);
        const event = creations[creationIndex++];
        if (
          !event ||
          event.transactionHash !== execution.transactionHash ||
          orderHash(event.args.params) !== orderHash(params)
        )
          throw new Error("Incomplete conditional order history");
        if (orders.some((order) => orderHash(order) === orderHash(params)))
          throw new Error("Recreated conditional order");
        orders.push(params);
      } else if (isAddressEqual(call.to!, account)) {
        const decoded = decodeFunctionData({
          abi: accountAbi,
          data: call.data!,
        });
        if (
          decoded.functionName !== "setDomainVerifier" ||
          decoded.args[0] !== domain ||
          !isAddressEqual(decoded.args[1], COMPOSABLE_COW)
        )
          throw new Error("Unrecognized Safe self-call");
      } else tokenCalls.push(call);
    }
  }
  if (creationIndex !== creations.length)
    throw new Error("Unaccounted conditional orders");
  const tokens = new Set(
    orders.map((params) => decodeSchedule(params).sellToken.toLowerCase()),
  );
  for (const call of tokenCalls) {
    if (!tokens.has(call.to!.toLowerCase()))
      throw new Error("Unrecognized token");
    const decoded = decodeFunctionData({ abi: erc20Abi, data: call.data! });
    if (
      decoded.functionName === "approve" &&
      isAddressEqual(decoded.args[0], COW_VAULT_RELAYER)
    )
      continue;
    if (
      decoded.functionName === "transferFrom" &&
      isAddressEqual(decoded.args[0], controller) &&
      isAddressEqual(decoded.args[1], account)
    )
      continue;
    if (
      decoded.functionName === "transfer" &&
      isAddressEqual(decoded.args[0], controller)
    )
      continue;
    throw new Error("Unrecognized token action");
  }
  if (
    removed.some((hash) => !orders.some((order) => orderHash(order) === hash))
  )
    throw new Error("Unknown removed order");
  return orders;
}

export async function idleAccount(
  client: PublicClient,
  account: Address,
  history: ConditionalOrderParams[],
  block: { number: bigint; timestamp: bigint },
): Promise<void> {
  for (const params of history) {
    const state = await readOrderState(
      client,
      { account, params, orderHash: orderHash(params) },
      block.number,
    );
    if (state.registered && (state.start === 0n || block.timestamp < state.end))
      throw new Error("TWAP Safe has a live order");
    const allowance = await client.readContract({
      address: state.schedule.sellToken,
      abi: erc20Abi,
      functionName: "allowance",
      args: [account, COW_VAULT_RELAYER],
      blockNumber: block.number,
    });
    if (allowance !== 0n)
      throw new Error(
        "TWAP Safe has an outstanding allowance; recover the previous order first",
      );
  }
}

export async function prepareAccount(
  module: Swaps,
  controller: Address,
  hash?: Hex,
): Promise<AccountPlan> {
  const client = await module.getClient();
  const chainId = await module.getChainId();
  const deployment = safeDeployment(chainId);
  await requireCode(module, [
    deployment.proxyFactory,
    deployment.l2Singleton,
    deployment.multiSendCallOnly,
  ]);
  let reserved = module.twapReservations.get(client);
  if (!reserved) {
    reserved = new Set();
    module.twapReservations.set(client, reserved);
  }
  const block = await client.getBlock();
  const domain = await client.readContract({
    address: COMPOSABLE_COW,
    abi: cowAbi,
    functionName: "domainSeparator",
    blockNumber: block.number,
  });
  for (let slot = 0; slot < MAX_ACCOUNT_SLOTS; slot++) {
    const predicted = await prediction(module, controller, slot);
    const account = predicted.address;
    if (reserved.has(account.toLowerCase())) continue;
    const code = await client.getCode({
      address: account,
      blockNumber: block.number,
    });
    let nonce = 0n;
    let configure = true;
    const deploy: TransactionAction[] = [];
    if (code && code !== "0x") {
      try {
        const health = await inspectAccount(
          client,
          account,
          controller,
          chainId,
          block.number,
        );
        const history = await accountHistory(
          client,
          account,
          controller,
          chainId,
          health.nonce,
          block.number,
        );
        await idleAccount(client, account, history, block);
        if (history.some((params) => orderHash(params) === hash)) continue;
        // Recheck after potentially slow archive/log reads, just before
        // returning actions. Proposals still require execution-time simulation.
        const latest = await client.getBlock();
        const current = await inspectAccount(
          client,
          account,
          controller,
          chainId,
          latest.number,
        );
        if (current.nonce !== health.nonce) continue;
        await idleAccount(client, account, history, latest);
        nonce = health.nonce;
        configure = health.configure;
      } catch {
        // Neither an RPC history gap nor incompatible state justifies reuse.
        continue;
      }
    } else
      deploy.push(
        encodeSafeDeployment(deployment, predicted.initializer, predicted.salt),
      );
    reserved.add(account.toLowerCase());
    return {
      account,
      slot,
      nonce,
      deploy,
      configure: configure
        ? [
            {
              to: account,
              data: encodeFunctionData({
                abi: accountAbi,
                functionName: "setDomainVerifier",
                args: [domain, COMPOSABLE_COW],
              }),
            },
          ]
        : [],
    };
  }
  throw new ErrorException(
    "No idle compatible TWAP Safe in the first 32 account slots; cancel/recover outstanding orders first",
  );
}

/** Repeat checks after quotes/valuation, before emitting funding actions. */
export async function revalidateAccount(
  module: Swaps,
  controller: Address,
  plan: AccountPlan,
  hash: Hex,
) {
  const client = await module.getClient();
  const chainId = await module.getChainId();
  const block = await client.getBlock();
  if (plan.deploy.length) {
    const code = await client.getCode({
      address: plan.account,
      blockNumber: block.number,
    });
    if (code && code !== "0x")
      throw new ErrorException(
        "TWAP account was deployed during preflight; rebuild the transaction",
      );
  } else {
    const health = await inspectAccount(
      client,
      plan.account,
      controller,
      chainId,
      block.number,
    );
    if (health.nonce !== plan.nonce)
      throw new ErrorException(
        "TWAP account changed during preflight; rebuild the transaction",
      );
    const history = await accountHistory(
      client,
      plan.account,
      controller,
      chainId,
      health.nonce,
      block.number,
    );
    await idleAccount(client, plan.account, history, block);
    if (history.some((params) => orderHash(params) === hash))
      throw new ErrorException(
        "This TWAP already used this account; choose a fresh --salt",
      );
  }
  const end = await client.getBlock({ blockNumber: block.number });
  if (end.hash !== block.hash)
    throw new ErrorException("Chain reorganized during TWAP preflight; retry");
  return block;
}

export function executeAccount(
  chainId: number,
  account: Address,
  controller: Address,
  nonce: bigint,
  calls: TransactionAction[],
): TransactionAction {
  return encodeExecTransaction(
    account,
    buildSafeTx(calls, nonce, safeDeployment(chainId)),
    preValidatedSignature(controller),
  );
}

/** References are untrusted input: never execute from an arbitrary supplied Safe. */
export async function ownedAccount(
  module: Module,
  ref: TwapReference,
): Promise<{
  client: PublicClient;
  block: Block & { number: bigint; hash: Hex };
  nonce: bigint;
}> {
  const chainId = await module.getChainId();
  if (chainId !== ref.chainId)
    throw new ErrorException(`TWAP reference belongs to chain ${ref.chainId}`);
  const controller = await module.getSender();
  if (!isAddressEqual(controller, ref.controller))
    throw new ErrorException(
      "TWAP must be managed by its original controller (@sender)",
    );
  if (ref.slot === null)
    throw new ErrorException(
      "This TWAP belongs to the Safe itself, not to an execution account",
    );
  const predicted = await prediction(module, controller, ref.slot);
  if (!isAddressEqual(predicted.address, ref.account))
    throw new ErrorException(
      "TWAP account does not match its controller and slot",
    );
  const client = await module.getClient();
  const block = await client.getBlock();
  const health = await inspectAccount(
    client,
    ref.account,
    controller,
    chainId,
    block.number,
  );
  const history = await accountHistory(
    client,
    ref.account,
    controller,
    chainId,
    health.nonce,
    block.number,
  );
  if (!history.some((params) => orderHash(params) === ref.orderHash))
    throw new ErrorException(
      "TWAP reference is not in the account's verified order history",
    );
  for (const params of history) {
    if (orderHash(params) === ref.orderHash) continue;
    const state = await readOrderState(
      client,
      { account: ref.account, params, orderHash: orderHash(params) },
      block.number,
    );
    if (state.registered && (state.start === 0n || block.timestamp < state.end))
      throw new ErrorException(
        "Another live TWAP uses this account; manage that order first",
      );
  }
  return { client, block, nonce: health.nonce };
}
