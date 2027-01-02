import type { CommandReport, NodesInterpreters } from "@evmcrispr/sdk";
import { ErrorException, phrase, rethrowUnanswered } from "@evmcrispr/sdk";
import type { SmartBatchPlan } from "@evmcrispr/sdk/onchain";
import type { Address } from "viem";
import { isAddressEqual, type PublicClient, zeroAddress } from "viem";
import type Safe from "..";
import {
  FALLBACK_HANDLER_STORAGE_SLOT,
  isDeployment,
  KNOWN_FALLBACK_HANDLERS,
} from "../addresses";
import {
  getOwners,
  getSafeVersion,
  getSlotAddress,
  getThreshold,
} from "./reads";
import {
  requestSafeSignature,
  type SignatureRequest,
  safeRequest,
  signatureTask,
} from "./sign";
import {
  mergeSafeSignables,
  messageSignable,
  nestedPayload,
  type SafeSignable,
  type SafeSignature,
  usesHashEip1271,
} from "./signables";
import { confirmInSimulation } from "./simulated";

/** Owner Safes are followed this many levels deep. */
export const MAX_OWNER_SAFE_DEPTH = 3;

/** Only this outcome allows a proposer to try the delegate route. */
export class NotOwner extends ErrorException {}

const safeVersionOf = async (
  client: PublicClient,
  address: Address,
): Promise<string | undefined> => {
  try {
    const code = await client.getCode({ address });
    if (!code || code === "0x") return undefined;
    return await getSafeVersion(client, address);
  } catch (err) {
    rethrowUnanswered(err);
    return undefined;
  }
};

/** How `account` owns `safe`: `[safe]` for a direct owner, or
 *  `[safe, B, …]` when it owns owner Safe B (up to 3 levels deep). A direct
 *  owner wins; among several owner Safes, `via` picks the first one. */
export async function resolveOwnerPath(
  module: Safe,
  safe: Address,
  account: Address,
  via?: Address,
): Promise<Address[]> {
  const client = await module.getClient();
  const owners = await getOwners(client, safe);
  if (!via && owners.some((o) => isAddressEqual(o, account))) return [safe];
  let frontier: Address[][] = [[safe]];
  // Two first owners can share a nested Safe. They are distinct signature
  // slots even when the rest of the route is identical. Cache reads per
  // Safe, but track visits separately for each first owner.
  const children = new Map<string, Address[]>([[safe.toLowerCase(), owners]]);
  const visited = new Set<string>();
  for (let depth = 1; depth <= MAX_OWNER_SAFE_DEPTH; depth++) {
    const next: Address[][] = [];
    const found: Address[][] = [];
    for (const path of frontier) {
      const parentOwners = children.get(path.at(-1)!.toLowerCase())!;
      for (const owner of parentOwners) {
        if (isAddressEqual(owner, safe)) continue;
        if (depth === 1 && via && !isAddressEqual(owner, via)) continue;
        const address = owner.toLowerCase();
        const visit = `${(path[1] ?? owner).toLowerCase()}:${address}`;
        if (visited.has(visit)) continue;
        visited.add(visit);
        if (!children.has(address))
          children.set(
            address,
            (await safeVersionOf(client, owner))
              ? await getOwners(client, owner)
              : [],
          );
        const nested = children.get(address)!;
        if (!nested.length) continue;
        const candidate = [...path, owner];
        if (nested.some((o) => isAddressEqual(o, account)))
          found.push(candidate);
        else next.push(candidate);
      }
    }
    if (found.length === 1) return found[0];
    if (found.length > 1)
      throw new ErrorException(
        `${account} owns Safe ${safe} through several owner Safes; pick one with --via:\n${found.map((p) => `  ${p.slice(1).join(" → ")}`).join("\n")}`,
      );
    frontier = next;
  }
  throw new NotOwner(
    via
      ? `${account} does not own Safe ${safe} through owner Safe ${via}`
      : `${account} is not an owner of Safe ${safe}, directly or through owner Safes (up to ${MAX_OWNER_SAFE_DEPTH} levels)`,
  );
}

/** Whether the connected account's signature alone completes every owner
 *  Safe along `path` (all their thresholds are 1). */
export async function signsAlone(
  client: PublicClient,
  path: Address[],
): Promise<boolean> {
  for (const safe of path.slice(1))
    if ((await getThreshold(client, safe)) !== 1n) return false;
  return true;
}

/** The connected wallet's signature slot for `signable` (at `path[0]`),
 *  through the owner Safes of `path`: an EIP-712 signature for a direct
 *  owner, otherwise a contract signature of `path[1]` collecting the
 *  signatures of its own owners, recursively. */
export async function signThrough(
  module: Safe,
  interpreters: NodesInterpreters,
  signable: SafeSignable,
  path: Address[],
  request: SignatureRequest,
): Promise<{ owner: Address; signature: SafeSignature }> {
  if (path.length === 1) {
    const { owner, signature } = await requestSafeSignature(
      module,
      interpreters,
      signable,
      request,
    );
    return { owner, signature };
  }
  const { ownerSafe, message, inner } = await ownerMessage(
    module,
    signable,
    path,
  );
  const { signature } = await signThrough(
    module,
    interpreters,
    inner,
    path.slice(1),
    { ...request, through: ownerSafe },
  );
  return {
    owner: ownerSafe,
    signature: {
      type: "contract",
      owner: ownerSafe,
      message,
      signatures: [signature],
    },
  };
}

async function ownerMessage(
  module: Safe,
  signable: SafeSignable,
  path: Address[],
) {
  const client = await module.getClient();
  const [safe, ownerSafe] = path;
  const [version, ownerVersion] = await Promise.all([
    getSafeVersion(client, safe),
    getSafeVersion(client, ownerSafe),
  ]);
  // The legacy check belongs to the owner Safe's fallback handler. Its
  // owners can upgrade that handler independently, or keep it on upgrade.
  if (!usesHashEip1271(version)) {
    const handler = await getSlotAddress(
      client,
      ownerSafe,
      FALLBACK_HANDLER_STORAGE_SLOT,
    );
    const known = KNOWN_FALLBACK_HANDLERS.some((a) =>
      isAddressEqual(a, handler),
    );
    // For custom handlers retain the version-based compatibility check.
    if (
      isAddressEqual(handler, zeroAddress) ||
      (known
        ? isDeployment("fallbackHandler", handler)
        : usesHashEip1271(ownerVersion))
    )
      throw new ErrorException(
        `owner Safe ${ownerSafe} (Safe ${ownerVersion}) cannot sign for Safe ${safe} (Safe ${version}) off-chain: its fallback handler lacks the legacy EIP-1271 check; confirm on-chain with safe:confirm-onchain instead`,
      );
  }
  const message = nestedPayload(signable, version);
  const inner = messageSignable(signable.chainId, ownerSafe, message);
  return { ownerSafe, message, inner };
}

/** The wallet signs the innermost owner's message, even when the fork
 *  records only the outer owner's approval. */
export async function previewThrough(
  module: Safe,
  interpreters: NodesInterpreters,
  signable: SafeSignable,
  path: Address[],
  executionPlan?: SmartBatchPlan,
) {
  if (!interpreters.previewWallet) return;
  for (let i = 0; i + 1 < path.length; i++)
    signable = (await ownerMessage(module, signable, path.slice(i))).inner;
  interpreters.previewWallet(
    safeRequest(
      await module.getConnectedAccount(true),
      signable,
      executionPlan,
    ),
  );
}

/** Sign as an owner of the Safe — directly or through owner Safes — and
 *  return the Safe transaction or Safe message with the signature added. */
export async function walletSignSafeSignable(
  module: Safe,
  interpreters: NodesInterpreters,
  report: CommandReport,
  signable: SafeSignable,
  commandName: string,
  {
    via,
    executionPlan,
  }: { via?: Address; executionPlan?: SmartBatchPlan } = {},
): Promise<SafeSignable> {
  const account = await module.getConnectedAccount(true);
  const path = await resolveOwnerPath(module, signable.safe, account, via);
  // A simulation holds no keys: the slot the signature would fill is
  // confirmed on the fork, and the JSON goes on without a signature for it.
  if (interpreters.simulation) {
    if (!(await signsAlone(await module.getClient(), path)))
      throw new ErrorException(
        `owner Safe ${path[1]} needs more signatures than yours, and a simulation cannot collect them in JSON: confirm with safe:confirm, which queues the owner Safe's approval for its owners to confirm and execute`,
      );

    const owner = path[1] ?? account;
    await previewThrough(module, interpreters, signable, path, executionPlan);
    await confirmInSimulation(
      module,
      interpreters,
      signable,
      owner,
      commandName,
    );
    signatureTask(report, signable).done(
      phrase(
        "$owner confirms it on the fork. The JSON carries no signature for it",
        { owner },
      ),
    );
    return signable;
  }
  const task = signatureTask(report, signable);
  const { signature } = await signThrough(
    module,
    interpreters,
    signable,
    path,
    { commandName, executionPlan, task },
  );
  const signed = await mergeSafeSignables(signable, [signature]);
  const { length } = signed.signatures;
  task.done(
    length > 1
      ? phrase("Signed, $count signatures so far", { count: length })
      : "Signed",
  );
  return signed;
}
