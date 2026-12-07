import {
  type Action,
  ErrorException,
  type Module,
  sendInline,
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

/**
 * Put the contracts of `names` on the module's chain, the ones missing only,
 * sending each creation now through the host: what `contracts:install`
 * runs, for a command of any module that needs one of them on the chain.
 * Logs what it finds and what it deploys; fails if a contract is not at its
 * address once its creation is mined.
 */
export async function installKnownSets(
  module: Module,
  interpreters: { actionCallback?: (action: Action) => Promise<unknown> },
  names: KnownSetName[],
): Promise<void> {
  const chainId = await module.getChainId();
  const client = await module.getClient();
  const plan = await planInstall(client, names);
  for (const name of plan.added)
    module.context.log(
      `The ${name} set is installed too: the others are deployed through it`,
    );

  for (const step of plan.steps) {
    const { contract } = step;
    if (step.kind === "present") {
      module.context.log(`${contract.name} is already at ${contract.address}`);
      continue;
    }
    if (step.kind === "create2") {
      await sendInline(module, interpreters, {
        to: ARACHNID_DEPLOYER,
        data: replayData(step.contract),
        chainId,
      });
    } else {
      if (step.funding > 0n)
        await sendInline(module, interpreters, {
          to: step.contract.signer,
          value: step.funding,
          chainId,
        });
      await sendInline(module, interpreters, {
        type: "rpc",
        method: "eth_sendRawTransaction",
        params: [step.transaction.rawTransaction],
      });
    }
    if (!(await hasCode(client, contract.address)))
      throw new ErrorException(
        `${contract.name} is not at ${contract.address} after its creation was mined`,
      );
    module.context.log(`${contract.name} deployed at ${contract.address}`);
  }
}
