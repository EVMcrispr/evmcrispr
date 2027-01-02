import type { Action, CommandReport, Module } from "@evmcrispr/sdk";
import {
  chainName,
  ErrorException,
  explorerLink,
  lowerFirst,
  type Phrase,
  phrase,
} from "@evmcrispr/sdk";
import type { Address, PublicClient } from "viem";
import { concatHex, keccak256, parseTransaction } from "viem";
import { KNOWN_SETS, type KnownSetName, loadKnownSet } from "./index";

export type { KnownSetName } from "./index";

import {
  ARACHNID_DEPLOYER,
  ARACHNID_RUNTIME_HASH,
  type Create2Contract,
  type KnownContract,
  type PresignedContract,
  type PresignedTransaction,
} from "./types";

/** One step of an installation: something to send, or nothing. */
export type InstallStep =
  | { kind: "present"; contract: KnownContract }
  | { kind: "create2"; contract: Create2Contract }
  | {
      kind: "presigned";
      contract: PresignedContract;
      transaction: PresignedTransaction;
      /** What the wallet sends the signer first (0 when it holds enough). */
      funding: bigint;
    };

export interface InstallPlan {
  sets: KnownSetName[];
  /** Sets added because another needs them (the deployer). */
  added: KnownSetName[];
  steps: InstallStep[];
}

/** Whether the address holds code on the client's chain. */
export const hasCode = async (client: PublicClient, address: Address) => {
  const code = await client.getCode({ address });
  return code !== undefined && code !== "0x";
};

/** The creation code a presigned transaction carries. */
const creationCode = (transaction: PresignedTransaction) =>
  parseTransaction(transaction.rawTransaction).data ?? "0x";

/**
 * What installing `names` on the client's chain takes. Code already at an
 * address is the contract itself (a CREATE2 address commits to its init code,
 * a keyless signer's nonce-0 address to its presigned creation), so it is
 * skipped without reading it further.
 */
export async function planInstall(
  client: PublicClient,
  names: KnownSetName[],
): Promise<InstallPlan> {
  const requested = new Set(names);
  const added: KnownSetName[] = [];
  const loaded = new Map<KnownSetName, KnownContract[]>();
  for (const name of requested)
    loaded.set(name, (await loadKnownSet(name)).contracts);

  const needsDeployer = (
    await Promise.all(
      [...loaded.values()]
        .flat()
        .filter((c) => c.kind === "create2")
        .map(async (c) => !(await hasCode(client, c.address))),
    )
  ).some(Boolean);
  if (needsDeployer) {
    const code = await client.getCode({ address: ARACHNID_DEPLOYER });
    if (code && code !== "0x") {
      if (keccak256(code) !== ARACHNID_RUNTIME_HASH)
        throw new ErrorException(
          `${ARACHNID_DEPLOYER} holds other code than the Arachnid CREATE2 deployer on this chain: nothing is deployed through it`,
        );
    } else if (!requested.has("create2")) {
      requested.add("create2");
      added.push("create2");
      loaded.set("create2", (await loadKnownSet("create2")).contracts);
    }
  }

  const sets = KNOWN_SETS.filter((name) => requested.has(name));
  const steps: InstallStep[] = [];
  for (const name of sets) {
    for (const contract of loaded.get(name)!) {
      if (await hasCode(client, contract.address)) {
        steps.push({ kind: "present", contract });
        continue;
      }
      if (contract.kind === "create2") {
        steps.push({ kind: "create2", contract });
        continue;
      }
      steps.push(await planPresigned(client, contract));
    }
  }
  return { sets, added, steps };
}

async function planPresigned(
  client: PublicClient,
  contract: PresignedContract,
): Promise<InstallStep> {
  const nonce = await client.getTransactionCount({
    address: contract.signer,
  });
  if (nonce !== 0)
    throw new ErrorException(
      `${contract.name} can never be deployed at ${contract.address} on this chain: its one-time signer ${contract.signer} has already sent a transaction`,
    );
  // A presigned creation that runs out of gas spends the signer's only
  // nonce: it is sent only at a gas limit the chain says is enough.
  let needed: bigint;
  try {
    needed = await client.estimateGas({
      account: contract.signer,
      data: creationCode(contract.transactions[0]!),
    });
  } catch (error) {
    throw new ErrorException(
      `${contract.name} cannot be created on this chain: estimating its creation failed (${(error as Error).message.split("\n")[0]})`,
    );
  }
  const transaction = contract.transactions.find(
    (t) => BigInt(t.gas) >= needed,
  );
  if (!transaction)
    throw new ErrorException(
      `${contract.name} needs ${needed} gas to be created on this chain, more than its presigned transactions allow (${contract.transactions.map((t) => BigInt(t.gas)).join(", ")}): sending one would spend its signer's only nonce and leave the address empty forever`,
    );
  const balance = await client.getBalance({ address: contract.signer });
  const cost = BigInt(transaction.cost);
  return {
    kind: "presigned",
    contract,
    transaction,
    funding: balance >= cost ? 0n : cost - balance,
  };
}

/** The calldata of a replay through the deployer. */
export const replayData = (contract: Create2Contract) =>
  concatHex([contract.salt, contract.initCode]);

const SET_TITLES: Record<KnownSetName, string> = {
  create2: "the CREATE2 deployer",
  multicall3: "Multicall3",
  createx: "CreateX",
  "smart-batches": "the smart-batch executor",
  assertions: "the assertions contracts",
  entrypoint: "the ERC-4337 EntryPoint",
  permit2: "Permit2",
  safe: "the Safe v1.5.0 contracts",
};

/** "Install Permit2 and CreateX on Chiado". */
function installTitle(names: KnownSetName[], chainId: number): Phrase {
  const sets = [...new Set(names)].map((name) => SET_TITLES[name]);
  const what =
    sets.length > 3
      ? `${sets.length} sets of contracts`
      : sets.length > 1
        ? `${sets.slice(0, -1).join(", ")} and ${sets.at(-1)}`
        : sets[0];
  return phrase("Install $what on $chain", { what, chain: chainName(chainId) });
}

/** What an installation did: "9 contracts: 2 were already there, 7
 *  deployed". */
function installed(total: number, present: number): Phrase {
  const all = `${total} contract${total === 1 ? "" : "s"}`;
  if (present === total)
    return total === 1
      ? phrase("It was already there")
      : phrase("All $all were already there", { all });
  if (present === 0) return phrase("$all deployed", { all });
  return phrase("$all: $present $were already there, $deployed deployed", {
    all,
    present,
    were: present === 1 ? "was" : "were",
    deployed: total - present,
  });
}

/**
 * Put the contracts of `names` on the module's chain, the ones missing only,
 * sending each creation now through the host: what `contracts:install`
 * runs, for a command of any module that needs one of them on the chain.
 * Its task has a step per contract; it fails if a contract is not at its
 * address once its creation is mined.
 */
export async function installKnownSets(
  module: Module,
  report: CommandReport,
  names: KnownSetName[],
): Promise<void> {
  const chainId = await module.getChainId();
  const client = await module.getClient();
  const task = report.task(installTitle(names, chainId));
  const { steps, added } = await task.work(
    "Checking which contracts are missing",
    () => planInstall(client, names),
    { uncounted: true },
  );
  const total = steps.length;
  task.plan(
    steps.map(({ kind, contract }) => ({
      title: phrase("$name", { name: contract.name }),
      done: kind === "present",
      href: explorerLink(chainId, "address", contract.address),
    })),
  );

  for (const [i, step] of steps.entries()) {
    if (step.kind === "present") continue;
    const { name, address } = step.contract;
    const doing = phrase("Deploying $name, $turn of $total", {
      name,
      turn: i + 1,
      total,
    });
    const send = (action: Action) =>
      task.ask("deploy it", action, {
        step: i,
        say: (status) => phrase("$doing: $status", { doing, status }),
        failed: (reason) => `${name} was not deployed: ${lowerFirst(reason)}`,
      });
    // The deployer was not asked for, unless it was.
    if (address === ARACHNID_DEPLOYER && added.length)
      task.note(
        phrase("$doing. The others are deployed through it", { doing }),
      );

    if (step.kind === "create2")
      await send({
        to: ARACHNID_DEPLOYER,
        data: replayData(step.contract),
        chainId,
      });
    else {
      if (step.funding > 0n)
        await send({ to: step.contract.signer, value: step.funding, chainId });
      await send({
        type: "rpc",
        method: "eth_sendRawTransaction",
        params: [step.transaction.rawTransaction],
      });
    }
    await task.work(
      doing,
      async () => {
        if (!(await hasCode(client, address)))
          throw new ErrorException(
            `${name} is not at ${address} after its creation was mined`,
          );
      },
      { step: i },
    );
    task.note(phrase("$name deployed at $address", { name, address }));
  }
  const present = steps.filter((step) => step.kind === "present").length;
  task.done(installed(total, present));
}
