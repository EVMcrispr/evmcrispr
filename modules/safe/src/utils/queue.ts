import type {
  BarewordNode,
  CommandReport,
  Node,
  NodesInterpreters,
  Task,
} from "@evmcrispr/sdk";
import {
  ErrorException,
  ErrorNotFound,
  encodeAction,
  NodeType,
  type Phrase,
  phrase,
} from "@evmcrispr/sdk";
import type { SmartBatchPlan } from "@evmcrispr/sdk/onchain";
import type { Address } from "viem";
import { type Hex, isAddressEqual, type PublicClient } from "viem";
import type Safe from "..";
import { safeDeployment } from "../addresses";
import {
  NotOwner,
  previewThrough,
  resolveOwnerPath,
  signsAlone,
  signThrough,
} from "./nested";
import { safeUint } from "./offline";
import type { PendingSafe } from "./pending";
import {
  assertSafeVersion,
  getOwners,
  getSafeNonce,
  getThreshold,
} from "./reads";
import { buildSafeTx } from "./safeTx";
import { requestSafeSignature, signatureTask } from "./sign";
import {
  expectKind,
  reviewSafeSignable,
  type SafeSignable,
  serviceSignature,
  signableHashes,
  signableSigners,
  transactionSignable,
} from "./signables";
import { confirmInSimulation, recordSimulated } from "./simulated";
import {
  activeDelegations,
  confirmMessage,
  confirmTransaction,
  fetchQueuedSignable,
  getNextNonce,
  getQueueLink,
  getServiceMessage,
  getServiceTransaction,
  proposeMessage,
  proposeTransaction,
} from "./txService";

/** Post one owner signature slot: as the proposal of a new item (the owner
 *  is the sender), or as a confirmation of a queued one. */
async function postSignature(
  module: Safe,
  signable: SafeSignable,
  owner: Address,
  signature: Hex,
  { proposal, origin }: { proposal: boolean; origin: string },
) {
  const { chainId, safe } = signable;
  if (signable.kind === "transaction") {
    if (proposal)
      await proposeTransaction(module, chainId, {
        safe,
        tx: signable.tx,
        safeTxHash: signable.safeTxHash,
        sender: owner,
        signature,
        origin,
      });
    else
      await confirmTransaction(module, chainId, signable.safeTxHash, signature);
  } else if (proposal)
    await proposeMessage(
      module,
      chainId,
      safe,
      signable.content!,
      signature,
      origin,
    );
  else
    await confirmMessage(module, chainId, signable.safeMessageHash, signature);
}

const itemHash = (signable: SafeSignable) =>
  signable.kind === "transaction"
    ? signable.safeTxHash
    : signable.safeMessageHash;

/** Who the connected wallet proposes as: an owner, directly or through an
 *  owner Safe (whose signature the service records as a confirmation), or
 *  a delegate of an owner (whose signature it does not). */
export type Proposer =
  | { kind: "owner"; path: Address[] }
  | { kind: "delegate"; delegator: Address };

export async function resolveProposer(
  module: Safe,
  safe: Address,
  via?: Address,
): Promise<Proposer> {
  const account = await module.getConnectedAccount(true);
  try {
    return {
      kind: "owner",
      path: await resolveOwnerPath(module, safe, account, via),
    };
  } catch (e) {
    if (via || !(e instanceof NotOwner)) throw e;
  }
  const [delegation] = await activeDelegations(
    module,
    await module.getChainId(),
    safe,
    await getOwners(await module.getClient(), safe),
    account,
  );
  if (!delegation)
    throw new ErrorException(
      `${account} is neither an owner of Safe ${safe}, directly or through owner Safes, nor a delegate of one of its owners; an owner can add it with safe:delegate add ${safe} ${account}`,
    );
  return { kind: "delegate", delegator: delegation.delegator };
}

/** Queue a Safe transaction or Safe message on the Safe Transaction Service.
 *  The owner signatures it carries are posted — EIP-712 ones, and owner Safe
 *  signatures once complete — the first proposing it and the rest becoming
 *  confirmations. Without any, the connected wallet signs: as an owner,
 *  directly or through an owner Safe it completes alone, which confirms it;
 *  or as a delegate, which the service shows but never counts. It shows in
 *  `task`, which says what is returned of it. */
export async function postToService(
  module: Safe,
  interpreters: NodesInterpreters,
  signable: SafeSignable,
  {
    commandName,
    origin,
    executionPlan,
    simulatedConfirmation,
    reviewedSignatures,
    via,
    proposedBy,
    task,
  }: {
    commandName: string;
    origin: string;
    executionPlan?: SmartBatchPlan;
    simulatedConfirmation?: boolean;
    reviewedSignatures?: Awaited<
      ReturnType<typeof reviewSafeSignable>
    >["signatures"];
    via?: Address;
    proposedBy?: Proposer;
    task: Task;
  },
): Promise<Phrase> {
  const { chainId, safe } = signable;
  const client = await module.getClient();
  const postable: { owner: Address; signature: Hex }[] = [];
  let pending = 0;
  if (signable.signatures.length) {
    const checks =
      reviewedSignatures ??
      (await reviewSafeSignable(signable, client)).signatures;
    for (const s of await signableSigners(signable)) {
      if (typeof s.signature === "string") {
        postable.push({ owner: s.owner, signature: s.signature });
        continue;
      }
      const check = checks.find(
        (c) => c.type === "contract" && isAddressEqual(c.owner, s.owner),
      );
      if (check?.status === "valid")
        postable.push({
          owner: s.owner,
          signature: await serviceSignature(chainId, s.owner, s.signature),
        });
      else pending++;
    }
  }
  if (interpreters.simulation) {
    if (postable.length || simulatedConfirmation) {
      recordSimulated(module, signable);
      return phrase("Proposed with the signatures it carries. $next", {
        next: NOTHING_POSTED,
      });
    }
    return proposeInSimulation(module, interpreters, signable, {
      commandName,
      executionPlan,
      via,
      proposedBy,
    });
  }
  if (postable.length === 0 && proposedBy?.kind === "delegate") {
    if (signable.kind !== "transaction")
      throw new ErrorException(
        "a delegate cannot propose a Safe message: the service takes messages signed by an owner only",
      );
    const account = await module.getConnectedAccount(true);
    const { signature } = await requestSafeSignature(
      module,
      interpreters,
      signable,
      { commandName, executionPlan, task },
    );
    await task.work(
      "posting the proposal",
      () =>
        proposeTransaction(module, chainId, {
          safe,
          tx: signable.tx,
          safeTxHash: signable.safeTxHash,
          sender: account,
          signature,
          origin,
        }),
      { uncounted: true },
    );
    return phrase("Proposed as a delegate");
  }
  if (postable.length === 0) {
    const path =
      proposedBy?.kind === "owner"
        ? proposedBy.path
        : await resolveOwnerPath(
            module,
            safe,
            await module.getConnectedAccount(true),
            via,
          );
    if (!(await signsAlone(client, path)))
      throw new ErrorException(
        `owner Safe ${path[1]} needs more signatures than yours, so it cannot propose alone: prepare the item with safe:propose-offline, collect the signatures with safe:confirm-offline, then post it with safe:propose`,
      );
    const { owner, signature } = await signThrough(
      module,
      interpreters,
      signable,
      path,
      { commandName, executionPlan, task },
    );
    postable.push({
      owner,
      signature: await serviceSignature(chainId, owner, signature),
    });
  }

  const [proposer, ...confirmations] = postable;
  await task.work(
    "posting the proposal",
    async () => {
      await postSignature(
        module,
        signable,
        proposer.owner,
        proposer.signature,
        { proposal: true, origin },
      );
      for (const { owner, signature } of confirmations)
        await postSignature(module, signable, owner, signature, {
          proposal: false,
          origin,
        });
    },
    { uncounted: true },
  );
  if (pending)
    task.warn(
      pending === 1
        ? "1 owner Safe signature is still incomplete and was not posted; keep collecting it with safe:confirm-offline"
        : phrase(
            "$pending owner Safe signatures are still incomplete and were not posted; keep collecting them with safe:confirm-offline",
            { pending },
          ),
    );
  return postable.length > 1
    ? phrase("Proposed with $count signatures", { count: postable.length })
    : phrase("Proposed");
}

/** The Safe's queue in the Safe web app, for a box; nothing on a chain the
 *  app does not serve. */
export function queueLinks(
  chainId: number,
  safe: Address,
): Record<string, string> {
  try {
    return { Queue: getQueueLink(chainId, safe) };
  } catch {
    return {};
  }
}

const NOTHING_POSTED = "Nothing was posted to the Safe Transaction Service";

/** `postToService` in a simulation: the item is queued on the simulated
 *  service with the signatures it carries, and where the wallet would have
 *  signed as an owner, the acting account's confirmation is recorded on the
 *  fork. Who may propose is decided as it is for the real service. */
async function proposeInSimulation(
  module: Safe,
  interpreters: NodesInterpreters,
  signable: SafeSignable,
  {
    commandName,
    executionPlan,
    via,
    proposedBy,
  }: {
    commandName: string;
    executionPlan?: SmartBatchPlan;
    via?: Address;
    proposedBy?: Proposer;
  },
): Promise<Phrase> {
  const { safe } = signable;
  if (proposedBy?.kind === "delegate") {
    if (signable.kind !== "transaction")
      throw new ErrorException(
        "a delegate cannot propose a Safe message: the service takes messages signed by an owner only",
      );
    await previewThrough(module, interpreters, signable, [safe], executionPlan);
    recordSimulated(module, signable);
    return phrase(
      "Proposed as a delegate of $delegator, with no confirmation. $next",
      { delegator: proposedBy.delegator, next: NOTHING_POSTED },
    );
  }
  const account = await module.getConnectedAccount(true);
  const path =
    proposedBy?.kind === "owner"
      ? proposedBy.path
      : await resolveOwnerPath(module, safe, account, via);
  if (!(await signsAlone(await module.getClient(), path)))
    throw new ErrorException(
      `owner Safe ${path[1]} needs more signatures than yours, so it cannot propose alone: prepare the item with safe:propose-offline, collect the signatures with safe:confirm-offline, then post it with safe:propose`,
    );
  await previewThrough(module, interpreters, signable, path, executionPlan);
  recordSimulated(module, signable);
  const owner = path[1] ?? account;
  await confirmInSimulation(module, interpreters, signable, owner, commandName);
  return phrase("Proposed and confirmed by $owner on the fork. $next", {
    owner,
    next: NOTHING_POSTED,
  });
}

/** How many owners confirmed an item, `owner` just now and the others as
 *  the service lists them, and how many the Safe needs. */
async function confirmationCount(
  module: Safe,
  client: PublicClient,
  signable: SafeSignable,
  owner: Address,
): Promise<[number, number]> {
  const { chainId, safe } = signable;
  const hash = signableHashes(signable).finalHash;
  const [{ confirmations }, threshold] = await Promise.all([
    signable.kind === "transaction"
      ? getServiceTransaction(module, chainId, hash)
      : getServiceMessage(module, chainId, hash),
    getThreshold(client, safe),
  ]);
  const owners = new Set(
    [owner, ...confirmations.map((c) => c.owner)].map((o) => o.toLowerCase()),
  );
  return [owners.size, Number(threshold)];
}

/** Confirm an item queued on the service, as the connected wallet through
 *  `path`. When the wallet completes every owner Safe alone, the signature
 *  is posted directly (off-chain, no gas). Otherwise the first owner Safe
 *  that needs more signatures confirms on-chain: an approveHash of the item
 *  is proposed in its own queue, recursively, the way Safe{Wallet} does:
 *  `counts` then says what that one is for. */
export async function confirmThroughPath(
  module: Safe,
  interpreters: NodesInterpreters,
  report: CommandReport,
  signable: SafeSignable,
  path: Address[],
  {
    commandName,
    origin,
    counts,
  }: { commandName: string; origin: string; counts?: Phrase },
): Promise<void> {
  const client = await module.getClient();
  const proposal = counts !== undefined;
  // In a simulation the queue is the simulated service's, and the slot the
  // wallet's signature would fill is confirmed on the fork.
  if (interpreters.simulation && proposal) recordSimulated(module, signable);
  if (interpreters.simulation && (await signsAlone(client, path))) {
    await previewThrough(module, interpreters, signable, path);
    const owner = path[1] ?? (await module.getConnectedAccount(true));
    await confirmInSimulation(
      module,
      interpreters,
      signable,
      owner,
      commandName,
    );
    signatureTask(report, signable).done(
      proposal
        ? phrase("$counts. $owner confirms it on the fork. $next", {
            counts,
            owner,
            next: NOTHING_POSTED,
          })
        : phrase("$owner confirms it on the fork: no signature is asked for", {
            owner,
          }),
    );
    return;
  }
  if (await signsAlone(client, path)) {
    const task = signatureTask(report, signable);
    for (const [label, url] of Object.entries(
      queueLinks(signable.chainId, signable.safe),
    ))
      task.link(phrase("$label", { label }), url);

    const { owner, signature } = await signThrough(
      module,
      interpreters,
      signable,
      path,
      { commandName, task },
    );
    await postSignature(
      module,
      signable,
      owner,
      await serviceSignature(signable.chainId, owner, signature),
      { proposal, origin },
    );
    if (counts) {
      task.done(counts);
      return;
    }
    const signed =
      path.length > 1
        ? phrase("Confirmed as owner Safe $owner", { owner: path[1] })
        : phrase("Confirmed");
    // The signature is posted: a count that cannot be read is left out.
    const count = await confirmationCount(
      module,
      client,
      signable,
      owner,
    ).catch(() => undefined);
    if (!count) {
      task.done(signed);
      return;
    }
    const [have, need] = count;
    task.done(phrase("$signed, $have of $need", { signed, have, need }), {
      amount: [Math.min(have, need), need],
    });
    return;
  }
  const ownerSafe = path[1];
  const threshold = await getThreshold(client, ownerSafe);
  const confirmation = transactionSignable(
    signable.chainId,
    ownerSafe,
    buildSafeTx(
      [
        encodeAction(signable.safe, "approveHash(bytes32)", [
          itemHash(signable),
        ]),
      ],
      await getNextNonce(module, client, signable.chainId, ownerSafe),
      await safeDeployment(client, ownerSafe),
    ),
  );
  await confirmThroughPath(
    module,
    interpreters,
    report,
    confirmation,
    path.slice(1),
    {
      commandName,
      origin,
      counts: phrase(
        "Owner Safe $ownerSafe needs $threshold signatures, so this is in its own queue. Once its owners confirm and execute it, it counts as its confirmation of $hash for Safe $safe",
        { ownerSafe, threshold, hash: itemHash(signable), safe: signable.safe },
      ),
    },
  );
}

/** The transaction the Safe web app uses to reject a pending one: a
 *  zero-value call from the Safe to itself at the same nonce. */
export const rejectionActions = (safe: `0x${string}`) => [{ to: safe }];

/** `cancel` written as a bare keyword (not the quoted text "cancel", which is
 *  a message) in place of a proposal's block. */
export const isCancelKeyword = (node: Node | undefined) =>
  node?.type === NodeType.Bareword && (node as BarewordNode).value === "cancel";

/** A rejection of whatever is pending at `nonce`. */
export async function rejectionSignable(
  module: Safe,
  safe: `0x${string}`,
  nonce: unknown,
): Promise<SafeSignable> {
  if (nonce === undefined)
    throw new ErrorException(
      "cancel needs --nonce: the nonce of the pending transaction to reject",
    );
  const chainId = await module.getChainId();
  const client = await module.getClient();
  await assertSafeVersion(client, safe);
  const at = safeUint(nonce, "nonce");
  const current = await getSafeNonce(client, safe);
  if (at < current)
    throw new ErrorException(
      `Safe nonce ${at} is already consumed (current on-chain nonce ${current}); there is nothing left to cancel`,
    );
  return transactionSignable(
    chainId,
    safe,
    buildSafeTx(rejectionActions(safe), at, await safeDeployment(client, safe)),
  );
}

/** A rejection to execute at `nonce` (by default the on-chain nonce, the
 *  only one that can execute; after `pending` executions, the nonce they
 *  leave). An owner executing it
 *  for a Safe its approval completes needs nothing else; otherwise it
 *  carries the confirmations it collected on the Safe Transaction Service. */
export async function executableRejection(
  module: Safe,
  safe: Address,
  nonce: unknown,
  executor: Address,
  pending?: PendingSafe,
): Promise<SafeSignable> {
  const earlier = pending?.executions ?? 0n;
  const client = await module.getClient();
  const current = (await getSafeNonce(client, safe)) + earlier;
  const rejection = await rejectionSignable(module, safe, nonce ?? current);
  expectKind(rejection, "transaction");
  const at = rejection.tx.nonce;
  if (at > current)
    throw new ErrorException(
      `a rejection executes at the ${earlier ? "nonce the earlier executions reach" : "current on-chain nonce"} ${current}; nonce ${at} still waits on ${at - current} earlier transaction${at - current === 1n ? "" : "s"}`,
    );
  if (
    (await reviewSafeSignable(rejection, client, {}, executor, pending)).ready
  )
    return rejection;
  try {
    return (
      await fetchQueuedSignable(module, rejection.chainId, safe, {
        kind: "txHash",
        hash: rejection.safeTxHash,
      })
    ).signable;
  } catch (e) {
    if (!(e instanceof ErrorNotFound)) throw e;
    throw new ErrorException(
      `the rejection at nonce ${at} needs ${await getThreshold(client, safe)} owner signatures and is not queued on the Safe Transaction Service: propose it with safe:propose ${safe} cancel --nonce ${at}, and execute it once the owners confirm it`,
    );
  }
}
