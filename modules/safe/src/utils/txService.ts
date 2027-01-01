import { chainLabel, ErrorException, ErrorNotFound } from "@evmcrispr/sdk";
import type { Address } from "viem";
import { getAddress, isAddressEqual, type PublicClient } from "viem";
import type Safe from "..";
import { CHAIN_SHORT_NAMES, TX_SERVICE_SLUGS } from "../addresses";
import { parseSafeJson, parseSafeTxFields, safeUint } from "./offline";
import { getSafeNonce } from "./reads";
import type { SafeTx } from "./safeTx";
import {
  contentMessageSignable,
  expectKind,
  parseContractSignatureBlob,
  parseSafeSignature,
  type SafeMessageContent,
  type SafeSignable,
  type SafeSignature,
  transactionSignable,
} from "./signables";
import {
  delegationKey,
  type SimulatedTransaction,
  simulatedItem,
  simulatedTransactions,
  withSimulatedDelegates,
} from "./simulated";

export const getChainShortName = (chainId: number): string => {
  const shortName = CHAIN_SHORT_NAMES.get(chainId);
  if (!shortName) {
    throw new ErrorException(
      `${chainLabel(chainId)} is not supported by the Safe Transaction Service; set $safe:serviceUrl to use a custom service`,
    );
  }
  return shortName;
};

const getServiceBaseUrl = (module: Safe, chainId: number): string => {
  const custom = module.getConfigBinding("serviceUrl");
  if (custom) return String(custom).replace(/\/$/, "");
  const slug = TX_SERVICE_SLUGS.get(chainId) ?? getChainShortName(chainId);
  return `https://api.safe.global/tx-service/${slug}`;
};

/** Whether there is a service to ask about this chain. */
const isServed = (module: Safe, chainId: number): boolean =>
  !!module.getConfigBinding("serviceUrl") ||
  TX_SERVICE_SLUGS.has(chainId) ||
  CHAIN_SHORT_NAMES.has(chainId);

const getServiceHeaders = (module: Safe): Record<string, string> => {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const apiKey = module.getConfigBinding("apiKey");
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
};

const serviceFetch = async (
  module: Safe,
  chainId: number,
  path: string,
  init?: RequestInit,
): Promise<any> => {
  const url = `${getServiceBaseUrl(module, chainId)}${path}`;
  const signal = module.context?.signal;
  signal?.throwIfAborted();
  if (init?.method && module.context?.dryRun)
    throw new ErrorException(
      "A dry run cannot write to the Safe Transaction Service. Execute the script to submit it.",
    );
  const timeout = AbortSignal.timeout(30_000);
  const res = await fetch(url, {
    ...init,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { ...getServiceHeaders(module), ...init?.headers },
  });
  signal?.throwIfAborted();
  if (res.status === 404) {
    throw new ErrorNotFound(`Safe Transaction Service: not found (${url})`);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new ErrorException(
      `Safe Transaction Service request failed (${res.status}): ${body || url}`,
    );
  }
  // POSTs answer 201 with an empty body.
  const text = await res.text();
  signal?.throwIfAborted();
  if (!text) return undefined;
  // Validate numbers before JSON.parse loses a fraction of a nonce or
  // typed message. A successful write can return unrelated metadata.
  return init?.method ? JSON.parse(text) : parseSafeJson(text);
};

/** Next free nonce: the on-chain nonce, skipping past any pending queued
 *  proposals on the service. Only trusted (owner- or delegate-signed)
 *  proposals count: anyone can push an unsigned one. */
export const getNextNonce = async (
  module: Safe,
  client: PublicClient,
  chainId: number,
  safe: Address,
): Promise<bigint> => {
  const chainNonce = await getSafeNonce(client, safe);
  // What the simulation queued counts like what the service lists.
  let next = simulatedTransactions(module, chainId, safe)
    .filter((t) => !t.executed)
    .reduce((n, t) => maxOf(n, afterNonce(t.signable.tx.nonce)), chainNonce);
  if (!isServed(module, chainId)) return next;
  try {
    const queue = await serviceFetch(
      module,
      chainId,
      `/api/v1/safes/${getAddress(safe)}/multisig-transactions/?executed=false&trusted=true&limit=1&ordering=-nonce`,
    );
    const results = serviceResults<Partial<ServiceTransaction>>(
      queue,
      "transaction",
    );
    if (results.length > 1)
      throw new ErrorException("Expected only the highest queued nonce");
    const tx = results[0];
    if (results.length) {
      // Some services return just the nonce for this query.
      checkListedTransaction({ safe, isExecuted: false, ...tx }, safe, true);
      next = maxOf(next, afterNonce(safeUint(tx.nonce, "queued nonce")));
    }
  } catch (err) {
    module.context?.signal?.throwIfAborted();
    // It does not know this Safe (not indexed yet), so nothing is queued.
    if (err instanceof ErrorNotFound) return next;
    throw new ErrorException(
      `couldn't ask the Safe Transaction Service which nonces ${safe} has queued, and a nonce in use would compete with its transaction: try again, or choose one with --nonce where the command takes it (${(err as Error).message})`,
    );
  }
  return next;
};

const maxOf = (a: bigint, b: bigint) => (a > b ? a : b);
const afterNonce = (nonce: bigint) => safeUint(nonce + 1n, "next nonce");

/** A transaction queued on the simulated service, as the real one would
 *  list it. It lists no confirmations: they are on-chain approvals, which
 *  the review finds on the fork, and whoever needs the signatures an item
 *  was posted with gets the item itself (`fetchQueuedSignable`). */
const simulatedServiceTx = ({
  signable,
  executed,
}: SimulatedTransaction): ServiceTransaction => ({
  safe: signable.safe,
  to: signable.tx.to,
  value: signable.tx.value.toString(),
  data: signable.tx.data === "0x" ? null : signable.tx.data,
  operation: signable.tx.operation,
  safeTxGas: signable.tx.safeTxGas.toString(),
  baseGas: signable.tx.baseGas.toString(),
  gasPrice: signable.tx.gasPrice.toString(),
  gasToken: signable.tx.gasToken,
  refundReceiver: signable.tx.refundReceiver,
  nonce: signable.tx.nonce.toString(),
  safeTxHash: signable.safeTxHash,
  confirmationsRequired: 0,
  isExecuted: executed,
  confirmations: [],
});

/** What the real service lists, with what the simulation queued. A service
 *  that cannot be asked is only an error when the simulation has nothing. */
const withSimulated = async (
  module: Safe,
  simulated: ServiceTransaction[],
  real: () => Promise<ServiceTransaction[]>,
): Promise<ServiceTransaction[]> => {
  if (!simulated.length) return real();
  const listed = await real().catch(() => []);
  module.context?.signal?.throwIfAborted();
  const known = new Set(simulated.map((t) => t.safeTxHash.toLowerCase()));
  return [
    ...listed.filter((t) => !known.has(t.safeTxHash.toLowerCase())),
    ...simulated,
  ].sort((a, b) => (BigInt(a.nonce) < BigInt(b.nonce) ? -1 : 1));
};

export interface ProposalPayload {
  safe: Address;
  tx: SafeTx;
  safeTxHash: `0x${string}`;
  sender: Address;
  /** An owner's signature, which the service records as its confirmation,
   *  or a delegate's, which it does not. */
  signature: `0x${string}`;
  origin: string;
}

export const proposeTransaction = async (
  module: Safe,
  chainId: number,
  { safe, tx, safeTxHash, sender, signature, origin }: ProposalPayload,
): Promise<void> => {
  // The service refuses addresses that are not EIP-55 checksummed.
  await serviceFetch(
    module,
    chainId,
    `/api/v1/safes/${getAddress(safe)}/multisig-transactions/`,
    {
      method: "POST",
      body: JSON.stringify({
        safe: getAddress(safe),
        to: getAddress(tx.to),
        value: tx.value.toString(),
        data: tx.data === "0x" ? null : tx.data,
        operation: tx.operation,
        safeTxGas: tx.safeTxGas.toString(),
        baseGas: tx.baseGas.toString(),
        gasPrice: tx.gasPrice.toString(),
        gasToken: getAddress(tx.gasToken),
        refundReceiver: getAddress(tx.refundReceiver),
        nonce: tx.nonce.toString(),
        contractTransactionHash: safeTxHash,
        sender: getAddress(sender),
        signature,
        origin,
      }),
    },
  );
};

/** Add an owner's EIP-712 signature to a transaction already queued on the
 *  service. */
export const confirmTransaction = async (
  module: Safe,
  chainId: number,
  safeTxHash: `0x${string}`,
  signature: `0x${string}`,
): Promise<void> => {
  await serviceFetch(
    module,
    chainId,
    `/api/v1/multisig-transactions/${safeTxHash}/confirmations/`,
    { method: "POST", body: JSON.stringify({ signature }) },
  );
};

export interface ServiceTransaction {
  safe: Address;
  to: Address;
  value: string;
  data: `0x${string}` | null;
  operation: 0 | 1;
  safeTxGas: string;
  baseGas: string;
  gasPrice: string;
  gasToken: Address;
  refundReceiver: Address;
  nonce: string;
  safeTxHash: `0x${string}`;
  confirmationsRequired: number;
  isExecuted: boolean;
  trusted?: boolean;
  /** The executing transaction, once the service saw it. */
  transactionHash?: `0x${string}` | null;
  confirmations: { owner: Address; signature: `0x${string}` }[];
}

function checkServiceHash(field: string, requested: string, received?: string) {
  if (
    received !== undefined &&
    (typeof received !== "string" ||
      received.toLowerCase() !== requested.toLowerCase())
  )
    throw new ErrorException(
      `${field} mismatch: the Safe Transaction Service returned a different item for ${requested}`,
    );
}

export const getServiceTransaction = async (
  module: Safe,
  chainId: number,
  safeTxHash: string,
): Promise<ServiceTransaction> => {
  const simulated = simulatedTransactions(module, chainId).find(
    (t) => t.signable.safeTxHash.toLowerCase() === safeTxHash.toLowerCase(),
  );
  if (simulated) return simulatedServiceTx(simulated);
  const tx = await serviceFetch(
    module,
    chainId,
    `/api/v1/multisig-transactions/${safeTxHash}/`,
  );
  checkServiceHash("safeTxHash", safeTxHash, tx.safeTxHash);
  return tx;
};

function checkListedTransaction(
  tx: Pick<ServiceTransaction, "safe" | "trusted" | "isExecuted">,
  safe: Address,
  pending: boolean,
) {
  if (
    !isAddressEqual(tx.safe, safe) ||
    (tx.trusted !== undefined && tx.trusted !== true) ||
    typeof tx.isExecuted !== "boolean" ||
    (pending && tx.isExecuted)
  )
    throw new ErrorException(
      "Safe Transaction Service returned a transaction outside the requested queue",
    );
}

function serviceResults<T>(
  page:
    | { results?: T[]; count?: number | null; next?: string | null }
    | undefined,
  kind: string,
): T[] {
  if (
    !Array.isArray(page?.results) ||
    (!page.results.length && page.next) ||
    (page.count != null &&
      (!Number.isSafeInteger(page.count) ||
        page.count < page.results.length ||
        (page.count > 0 && !page.results.length)))
  )
    throw new ErrorException(
      `Invalid ${kind} list from the Safe Transaction Service`,
    );
  return page.results;
}

/** A service can cap the requested page size. Count what it returned and
 *  keep the query on the configured service, even when next is a URL. */
async function servicePages<T>(
  module: Safe,
  chainId: number,
  path: string,
  kind: string,
  keyOf: (item: T) => string,
): Promise<T[]> {
  const items: T[] = [];
  const seen = new Set<string>();
  let count: number | undefined;
  for (;;) {
    const res = await serviceFetch(
      module,
      chainId,
      `${path}&limit=100&offset=${items.length}`,
    );
    const page = serviceResults<T>(res, kind);
    if (count !== undefined && res.count != null && count !== res.count)
      throw new ErrorException(
        `Safe Transaction Service returned an inconsistent ${kind} count`,
      );
    count ??= res.count ?? undefined;
    for (const item of page) {
      const key = keyOf(item);
      if (seen.has(key))
        throw new ErrorException(`Safe Transaction Service repeated a ${kind}`);
      seen.add(key);
      items.push(item);
    }
    if (!res.next) {
      if (count !== undefined && items.length !== count)
        throw new ErrorException(
          `Safe Transaction Service returned an inconsistent ${kind} count`,
        );
      return items;
    }
  }
}

const listTransactions = (
  module: Safe,
  chainId: number,
  safe: Address,
  query: string,
) =>
  servicePages<ServiceTransaction>(
    module,
    chainId,
    `/api/v1/safes/${getAddress(safe)}/multisig-transactions/?${query}`,
    "transaction",
    (tx) => tx.safeTxHash.toLowerCase(),
  );

export const getServiceTransactionsByNonce = async (
  module: Safe,
  chainId: number,
  safe: Address,
  nonce: bigint,
): Promise<ServiceTransaction[]> => {
  return withSimulated(
    module,
    simulatedTransactions(module, chainId, safe)
      .filter((t) => t.signable.tx.nonce === nonce)
      .map(simulatedServiceTx),
    async () => {
      const transactions = await listTransactions(
        module,
        chainId,
        safe,
        `nonce=${nonce}&trusted=true`,
      );
      for (const tx of transactions) {
        checkListedTransaction(tx, safe, false);
        if (safeUint(tx.nonce, "nonce") !== nonce)
          throw new ErrorException(
            `Safe Transaction Service returned a transaction for a different nonce than the requested nonce ${nonce}`,
          );
      }
      return transactions;
    },
  );
};

/** Trusted transactions pending on the service that can still execute:
 *  not executed, at `fromNonce` or later (a used nonce never executes), in
 *  nonce order. Walks every page. */
export const getQueuedTransactions = async (
  module: Safe,
  chainId: number,
  safe: Address,
  fromNonce: bigint,
): Promise<ServiceTransaction[]> => {
  const queued = await withSimulated(
    module,
    simulatedTransactions(module, chainId, safe)
      .filter((t) => !t.executed && t.signable.tx.nonce >= fromNonce)
      .map(simulatedServiceTx),
    () =>
      listTransactions(
        module,
        chainId,
        safe,
        `executed=false&trusted=true&nonce__gte=${fromNonce}&ordering=nonce`,
      ),
  );
  for (const tx of queued) {
    checkListedTransaction(tx, safe, true);
    if (safeUint(tx.nonce, "nonce") < fromNonce)
      throw new ErrorException(
        "Safe Transaction Service returned a transaction outside the requested queue",
      );
  }
  return queued;
};

/** The safeTxHashes of other trusted transactions queued at `nonce`: only
 *  one of them can ever execute. `undefined` when the service could not be
 *  asked. */
export const competingTransactions = async (
  module: Safe,
  chainId: number,
  safe: Address,
  nonce: bigint,
  safeTxHash?: string,
): Promise<string[] | undefined> => {
  let queued: ServiceTransaction[];
  try {
    queued = await getServiceTransactionsByNonce(module, chainId, safe, nonce);
  } catch {
    module.context?.signal?.throwIfAborted();
    return undefined;
  }
  return queued
    .filter(
      (t) =>
        !t.isExecuted &&
        t.safeTxHash.toLowerCase() !== safeTxHash?.toLowerCase(),
    )
    .map((t) => t.safeTxHash);
};

export const serviceTxToSafeTx = (tx: ServiceTransaction): SafeTx =>
  parseSafeTxFields({ ...tx, data: tx.data === null ? "0x" : tx.data });

export interface ServiceMessage {
  safe: Address;
  messageHash: `0x${string}`;
  message: SafeMessageContent;
  confirmations: { owner: Address; signature: `0x${string}` }[];
}

/** Queue a Safe message (text or EIP-712 typed data) with its first owner
 *  signature; the service derives the proposer from the signature. */
export const proposeMessage = async (
  module: Safe,
  chainId: number,
  safe: Address,
  message: SafeMessageContent,
  signature: `0x${string}`,
  origin?: string,
): Promise<void> => {
  await serviceFetch(
    module,
    chainId,
    `/api/v1/safes/${getAddress(safe)}/messages/`,
    {
      method: "POST",
      body: JSON.stringify({
        message,
        signature,
        ...(origin ? { origin } : {}),
      }),
    },
  );
};

export const getServiceMessage = async (
  module: Safe,
  chainId: number,
  safeMessageHash: string,
): Promise<ServiceMessage> => {
  const message = await serviceFetch(
    module,
    chainId,
    `/api/v1/messages/${safeMessageHash}/`,
  );
  checkServiceHash("safeMessageHash", safeMessageHash, message.messageHash);
  return message;
};

/** Add an owner signature to a Safe message already on the service. */
export const confirmMessage = async (
  module: Safe,
  chainId: number,
  safeMessageHash: `0x${string}`,
  signature: `0x${string}`,
): Promise<void> => {
  await serviceFetch(
    module,
    chainId,
    `/api/v1/messages/${safeMessageHash}/signatures/`,
    { method: "POST", body: JSON.stringify({ signature }) },
  );
};

const ownerConfirmations = (
  confirmations: { signature: `0x${string}` }[] | undefined,
) => {
  const signatures: SafeSignature[] = [];
  let skipped = 0;
  for (const c of confirmations ?? []) {
    try {
      signatures.push(parseSafeSignature(c.signature));
    } catch {
      // An owner Safe's confirmation: its static part and dynamic data.
      const contract = parseContractSignatureBlob(c.signature);
      if (contract) signatures.push(contract);
      else skipped++;
    }
  }
  return { signatures, skipped };
};

/** A queued transaction or message, rebuilt locally from the service data.
 *  Never trusts the service: the rebuilt item must hash to the requested
 *  hash, and belong to `safe`. EOA confirmations come along as signatures;
 *  other confirmation types are counted in `skipped` (on-chain approvals are
 *  found by the review anyway, the rest cannot be recovered locally). */
export async function fetchQueuedSignable(
  module: Safe,
  chainId: number,
  safe: Address,
  input:
    | { kind: "txHash"; hash: `0x${string}` }
    | { kind: "messageHash"; hash: `0x${string}` }
    | { kind: "nonce"; nonce: bigint },
): Promise<{
  signable: SafeSignable;
  skipped: number;
  serviceTx?: ServiceTransaction;
}> {
  module.context?.signal?.throwIfAborted();
  // What the simulation queued is taken as it was queued: it never left
  // the run, and the review still checks every signature it carries.
  if (input.kind !== "nonce") {
    const simulated = simulatedItem(module, chainId, input.hash);
    if (simulated) {
      const { signable, executed } = simulated;
      const kind = input.kind === "txHash" ? "transaction" : "message";
      if (signable.kind !== kind || !isAddressEqual(signable.safe, safe))
        throw new ErrorException(
          `${input.hash} is a Safe ${signable.kind} of Safe ${signable.safe} in this simulation, not a Safe ${kind} of ${safe}`,
        );
      return {
        signable,
        skipped: 0,
        ...(signable.kind === "transaction"
          ? { serviceTx: simulatedServiceTx({ signable, executed }) }
          : {}),
      };
    }
  }
  if (input.kind === "messageHash") {
    const serviceMessage = await getServiceMessage(module, chainId, input.hash);
    if (!isAddressEqual(serviceMessage.safe, safe))
      throw new ErrorException(
        `Safe message ${input.hash} belongs to Safe ${serviceMessage.safe}, not ${safe}`,
      );
    const rebuilt = contentMessageSignable(
      chainId,
      safe,
      serviceMessage.message,
    );
    expectKind(rebuilt, "message");
    if (rebuilt.safeMessageHash.toLowerCase() !== input.hash.toLowerCase())
      throw new ErrorException(
        `safeMessageHash mismatch: the Safe Transaction Service message for ${input.hash} hashes to ${rebuilt.safeMessageHash} — the service data may be tampered with; do NOT sign it`,
      );
    const { signatures, skipped } = ownerConfirmations(
      serviceMessage.confirmations,
    );
    return { signable: { ...rebuilt, signatures }, skipped };
  }
  let serviceTx: ServiceTransaction;
  if (input.kind === "txHash") {
    serviceTx = await getServiceTransaction(module, chainId, input.hash);
  } else {
    const queued = (
      await getServiceTransactionsByNonce(module, chainId, safe, input.nonce)
    ).filter((t) => !t.isExecuted);
    if (queued.length === 0)
      throw new ErrorNotFound(
        `no queued transaction found for Safe ${safe} at nonce ${input.nonce}`,
      );
    if (queued.length > 1)
      throw new ErrorException(
        `${queued.length} transactions are queued at nonce ${input.nonce} — only one can execute; pass the safeTxHash of the one you mean:\n${queued.map((t) => `  ${t.safeTxHash}`).join("\n")}`,
      );
    serviceTx = queued[0];
    // The merged list resolves competing proposals, but its simulated
    // rows omit signatures. Keep the original item just as a hash lookup does.
    const simulated = simulatedItem(module, chainId, serviceTx.safeTxHash);
    if (
      simulated?.signable.kind === "transaction" &&
      isAddressEqual(simulated.signable.safe, safe) &&
      simulated.signable.tx.nonce === input.nonce
    )
      return { signable: simulated.signable, skipped: 0, serviceTx };
  }
  if (!isAddressEqual(serviceTx.safe, safe))
    throw new ErrorException(
      `Safe transaction ${serviceTx.safeTxHash} belongs to Safe ${serviceTx.safe}, not ${safe}`,
    );
  const { signatures, skipped } = ownerConfirmations(serviceTx.confirmations);
  const signable = transactionSignable(
    chainId,
    safe,
    serviceTxToSafeTx(serviceTx),
    signatures,
  );
  expectKind(signable, "transaction");
  const requested = input.kind === "txHash" ? input.hash : serviceTx.safeTxHash;
  if (signable.safeTxHash.toLowerCase() !== requested.toLowerCase())
    throw new ErrorException(
      `safeTxHash mismatch: the Safe Transaction Service data for ${requested} hashes to ${signable.safeTxHash} — the service data may be tampered with; do NOT sign or execute this transaction`,
    );
  return { signable, skipped, serviceTx };
}

export const getQueueLink = (chainId: number, safe: Address): string =>
  `https://app.safe.global/transactions/queue?safe=${getChainShortName(
    chainId,
  )}:${safe}`;

export interface ServiceDelegate {
  /** `null`: valid for every Safe of the delegator. */
  safe: Address | null;
  delegate: Address;
  delegator: Address;
  label: string;
  expiryDate: string | null;
}

export const getDelegates = async (
  module: Safe,
  chainId: number,
  query: { safe?: Address; delegate?: Address; delegator?: Address },
): Promise<ServiceDelegate[]> => {
  const params = new URLSearchParams(
    Object.entries(query)
      .filter(([, v]) => v)
      .map(([k, v]) => [k, getAddress(v as Address)]),
  );
  const delegates = await withSimulatedDelegates(module, chainId, () =>
    servicePages<ServiceDelegate>(
      module,
      chainId,
      `/api/v2/delegates/?${params}`,
      "delegate",
      delegationKey,
    ),
  );
  return delegates.filter(
    (d) =>
      (!query.safe ||
        (d.safe !== null && isAddressEqual(d.safe, query.safe))) &&
      (!query.delegate || isAddressEqual(d.delegate, query.delegate)) &&
      (!query.delegator || isAddressEqual(d.delegator, query.delegator)),
  );
};

/** The delegates `owners` registered for `safe` (or for all their Safes)
 *  that have not expired: the accounts the service lets propose. */
export const activeDelegations = async (
  module: Safe,
  chainId: number,
  safe: Address,
  owners: Address[],
  delegate: Address,
): Promise<ServiceDelegate[]> =>
  (await getDelegates(module, chainId, { delegate })).filter(
    (d) =>
      (d.safe === null || isAddressEqual(d.safe, safe)) &&
      owners.some((o) => isAddressEqual(o, d.delegator)) &&
      (d.expiryDate === null || Date.parse(d.expiryDate) > Date.now()),
  );

/** What a delegator (or, to remove, the delegate) signs to add or remove a
 *  delegate: the delegate address and the current hour. */
export const delegateTypedData = (chainId: number, delegate: Address) => ({
  types: {
    EIP712Domain: [
      { name: "name", type: "string" },
      { name: "version", type: "string" },
      { name: "chainId", type: "uint256" },
    ],
    Delegate: [
      { name: "delegateAddress", type: "address" },
      { name: "totp", type: "uint256" },
    ],
  },
  primaryType: "Delegate",
  domain: { name: "Safe Transaction Service", version: "1.0", chainId },
  message: {
    delegateAddress: getAddress(delegate),
    totp: Math.floor(Date.now() / 1000 / 3600),
  },
});

export const addDelegate = async (
  module: Safe,
  chainId: number,
  body: {
    safe: Address | null;
    delegate: Address;
    delegator: Address;
    signature: `0x${string}`;
    label: string;
    expiryDate: string | null;
  },
): Promise<void> => {
  await serviceFetch(module, chainId, "/api/v2/delegates/", {
    method: "POST",
    body: JSON.stringify({
      ...body,
      safe: body.safe && getAddress(body.safe),
      delegate: getAddress(body.delegate),
      delegator: getAddress(body.delegator),
    }),
  });
};

export const removeDelegate = async (
  module: Safe,
  chainId: number,
  delegate: Address,
  body: { safe: Address | null; delegator: Address; signature: `0x${string}` },
): Promise<void> => {
  await serviceFetch(
    module,
    chainId,
    `/api/v2/delegates/${getAddress(delegate)}/`,
    {
      method: "DELETE",
      body: JSON.stringify({
        ...body,
        safe: body.safe && getAddress(body.safe),
        delegator: getAddress(body.delegator),
      }),
    },
  );
};
