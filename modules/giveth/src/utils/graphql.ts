import {
  ErrorException,
  fetchGraphql,
  type Module,
  overlaid,
  requireLive,
} from "@evmcrispr/sdk";
import type { Address } from "viem";
import { getAddress, isAddress, zeroAddress } from "viem";
import { CORS_PROXY_PREFIX, GIVETH_GRAPHQL_URL } from "../addresses";

export interface GivethProject {
  id: number;
  slug: string;
  addresses: {
    address: string;
    networkId: number;
    isRecipient: boolean;
    chainType: string;
  }[];
  anchorContracts: {
    address: string;
    networkId: number;
    isActive: boolean;
  }[];
}

/** impact-graph dedup-suffixes slugs (evmcrispr-0, giveth-matching-pool-0)
 *  and resolves the clean spelling via slug history, so strip the suffix
 *  wherever a slug is handed back. */
export function cleanSlug(slug: string): string {
  return slug.replace(/-0$/, "");
}

export async function postGraphql(
  module: Module,
  query: string,
  variables: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<any> {
  if (/^\s*mutation\b/.test(query)) requireLive(module, "Writing to Giveth");
  return fetchGraphql(
    CORS_PROXY_PREFIX + GIVETH_GRAPHQL_URL,
    { query, variables },
    { service: "Giveth", headers, signal: module.context.signal },
  );
}

const PROJECT_QUERY = `
query GetProject($slug: String!) {
  projectBySlug(slug: $slug) {
    id
    slug
    addresses {
      address
      networkId
      isRecipient
      chainType
    }
    anchorContracts {
      address
      networkId
      isActive
    }
  }
}
`;

/** GraphQL returns IDs both as decimal strings and as numbers. */
function givethId(value: unknown, name: string): number {
  const id =
    typeof value === "string" && /^[0-9]+$/.test(value) ? Number(value) : value;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0)
    throw new ErrorException(`Giveth returned an invalid ${name} id`);
  return id;
}

function projectIdentity(project: { id?: unknown; slug?: unknown } | null) {
  const id = givethId(project?.id, "project");
  if (typeof project?.slug !== "string" || !cleanSlug(project.slug).trim())
    throw new ErrorException("Giveth returned an invalid project slug");
  return { id, slug: cleanSlug(project.slug) };
}

export async function fetchProject(
  module: Module,
  slug: string,
): Promise<GivethProject> {
  const data = await postGraphql(module, PROJECT_QUERY, { slug });
  const project = data?.projectBySlug;
  if (!project) {
    throw new ErrorException("Project not found");
  }
  return {
    ...projectIdentity(project),
    addresses: project.addresses ?? [],
    anchorContracts: project.anchorContracts ?? [],
  };
}

function uniqueAddress(entries: { address: string }[], kind: string): Address {
  const addresses = new Set(
    entries.map(({ address }) => {
      if (
        typeof address !== "string" ||
        !isAddress(address, { strict: false }) ||
        address === zeroAddress
      )
        throw new ErrorException(`Giveth returned an invalid ${kind} address`);
      return getAddress(address);
    }),
  );
  if (addresses.size !== 1)
    throw new ErrorException(
      `Giveth returned conflicting ${kind} addresses on this chain`,
    );
  return [...addresses][0];
}

export function getRecipientAddress(
  project: GivethProject,
  chainId: number,
): Address {
  const entries = project.addresses.filter(
    (a) =>
      a.networkId === chainId &&
      a.isRecipient === true &&
      a.chainType === "EVM",
  );
  if (entries.length === 0) {
    throw new ErrorException("Project doesn't have an address on this chain");
  }
  return uniqueAddress(entries, "recipient");
}

export function getAnchor(project: GivethProject, chainId: number): Address {
  const entries = project.anchorContracts.filter(
    (a) => a.networkId === chainId && a.isActive === true,
  );
  if (entries.length === 0) {
    throw new ErrorException(
      "Project doesn't have an anchor contract on this chain (recurring donations are only available on Optimism and Base)",
    );
  }
  return uniqueAddress(entries, "anchor");
}

const USER_QUERY = `
query GetUser($address: String!) {
  userByAddress(address: $address) {
    id
  }
}
`;

/** Simulation-overlay keys (see `OffchainOverlay` in the sdk): a simulated
 *  `boost` records the allocation it would have set so `@giveth:boostedBy`
 *  and a later `boost --by` in the same `sim:fork` read it back. */
export const userOverlayKey = (address: string) =>
  `giveth:user:${address.toLowerCase()}`;
export const boostingsOverlayKey = (userId: number) =>
  `giveth:boostings:${userId}`;

/** Giveth user id for a wallet address, or undefined for unknown accounts. */
export async function fetchUserId(
  module: Module,
  address: string,
): Promise<number | undefined> {
  return overlaid(module, userOverlayKey(address), async () => {
    const data = await postGraphql(module, USER_QUERY, { address });
    if (data?.userByAddress === null) return undefined;
    return givethId(data?.userByAddress?.id, "user");
  });
}

const BOOSTINGS_QUERY = `
query GetPowerBoosting($userId: Int!) {
  getPowerBoosting(userId: $userId, take: 25) {
    powerBoostings {
      percentage
      project {
        id
        slug
      }
    }
  }
}
`;

export interface PowerBoosting {
  percentage: number;
  project: { id: number; slug: string };
}

export async function fetchPowerBoostings(
  module: Module,
  userId: number,
): Promise<PowerBoosting[]> {
  return overlaid(module, boostingsOverlayKey(userId), async () => {
    const data = await postGraphql(module, BOOSTINGS_QUERY, { userId });
    const boostings = data?.getPowerBoosting?.powerBoostings;
    if (!Array.isArray(boostings))
      throw new ErrorException("Giveth didn't return the current allocation");
    const active = new Set<number>();
    return boostings.map((row) => {
      const percentage = row?.percentage;
      if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100)
        throw new ErrorException("Giveth returned an invalid boost allocation");
      const project = projectIdentity(row.project);
      if (percentage > 0) {
        if (active.has(project.id))
          throw new ErrorException(
            "Giveth returned a duplicate project in the boost allocation",
          );
        active.add(project.id);
      }
      return { percentage, project };
    });
  });
}

// The production impact-graph takes flat args (the input-object form is the
// separate v6 backend) and returns the donation id as a bare Float.
const CREATE_DONATION_MUTATION = `
mutation CreateDonation($transactionId: String, $transactionNetworkId: Float!, $amount: Float!, $token: String!, $projectId: Float!, $tokenAddress: String, $anonymous: Boolean, $useDonationBox: Boolean, $relevantDonationTxHash: String) {
  createDonation(transactionId: $transactionId, transactionNetworkId: $transactionNetworkId, amount: $amount, token: $token, projectId: $projectId, tokenAddress: $tokenAddress, anonymous: $anonymous, useDonationBox: $useDonationBox, relevantDonationTxHash: $relevantDonationTxHash)
}
`;

export interface DonationRecord {
  txHash: string;
  chainId: number;
  /** Human units (not wei) — the API stores donation amounts as floats. */
  amount: number;
  tokenSymbol: string;
  tokenAddress: Address;
  projectId: number;
  anonymous: boolean;
  useDonationBox?: boolean;
  relevantDonationTxHash?: string;
}

/** Persist a sent donation in Giveth's database (requires a SIWE JWT). */
export async function recordDonation(
  module: Module,
  jwt: string,
  record: DonationRecord,
): Promise<number> {
  const data = await postGraphql(
    module,
    CREATE_DONATION_MUTATION,
    {
      transactionId: record.txHash,
      transactionNetworkId: record.chainId,
      amount: record.amount,
      token: record.tokenSymbol,
      projectId: record.projectId,
      tokenAddress: record.tokenAddress,
      anonymous: record.anonymous,
      useDonationBox: record.useDonationBox,
      relevantDonationTxHash: record.relevantDonationTxHash,
    },
    { Authorization: `Bearer ${jwt}`, authVersion: "2" },
  );
  const id = data?.createDonation;
  if (id == null) {
    throw new ErrorException("Giveth didn't confirm the donation record");
  }
  return givethId(id, "donation");
}

// Recurring donations (Superfluid streams to anchor contracts) have their
// own mutation family; the backend keys a stream on (projectId, networkId,
// currency), where currency is the UNDERLYING token's symbol, and takes the
// flow rate as a wei-per-second string.
const CREATE_RECURRING_DONATION_MUTATION = `
mutation CreateRecurringDonation($projectId: Int!, $networkId: Int!, $txHash: String!, $flowRate: String!, $currency: String!, $anonymous: Boolean, $isBatch: Boolean) {
  createRecurringDonation(projectId: $projectId, networkId: $networkId, txHash: $txHash, flowRate: $flowRate, currency: $currency, anonymous: $anonymous, isBatch: $isBatch) {
    id
  }
}
`;

const UPDATE_RECURRING_DONATION_MUTATION = `
mutation UpdateRecurringDonation($projectId: Int!, $networkId: Int!, $currency: String!, $txHash: String, $flowRate: String, $anonymous: Boolean, $status: String) {
  updateRecurringDonationParams(projectId: $projectId, networkId: $networkId, currency: $currency, txHash: $txHash, flowRate: $flowRate, anonymous: $anonymous, status: $status) {
    id
  }
}
`;

const UPDATE_RECURRING_DONATION_STATUS_MUTATION = `
mutation UpdateRecurringDonationStatus($donationId: Float!, $status: String) {
  updateRecurringDonationStatus(donationId: $donationId, status: $status) {
    id
  }
}
`;

export interface RecurringDonationRecord {
  txHash: string;
  chainId: number;
  /** Flow rate in wei/second. */
  flowRate: bigint;
  /** Underlying token symbol (native currency symbol for ETHx-style tokens). */
  currency: string;
  projectId: number;
  anonymous: boolean;
}

/** Record a new recurring donation; returns its id for status updates. */
export async function createRecurringDonation(
  module: Module,
  jwt: string,
  record: RecurringDonationRecord,
): Promise<number> {
  const data = await postGraphql(
    module,
    CREATE_RECURRING_DONATION_MUTATION,
    {
      projectId: record.projectId,
      networkId: record.chainId,
      txHash: record.txHash,
      flowRate: record.flowRate.toString(),
      currency: record.currency,
      anonymous: record.anonymous,
      isBatch: false,
    },
    { Authorization: `Bearer ${jwt}`, authVersion: "2" },
  );
  const id = data?.createRecurringDonation?.id;
  if (id == null) {
    throw new ErrorException(
      "Giveth didn't confirm the recurring donation record",
    );
  }
  return givethId(id, "donation");
}

/**
 * Update an existing recurring donation's rate, or end it with
 * `status: "ended"`. Falls back to creating the record when Giveth doesn't
 * know the stream (same recovery the Giveth UI performs).
 */
export async function updateRecurringDonation(
  module: Module,
  jwt: string,
  record: RecurringDonationRecord,
  status?: "ended",
): Promise<number> {
  let data: any;
  try {
    data = await postGraphql(
      module,
      UPDATE_RECURRING_DONATION_MUTATION,
      {
        projectId: record.projectId,
        networkId: record.chainId,
        currency: record.currency,
        txHash: record.txHash,
        flowRate: record.flowRate.toString(),
        anonymous: record.anonymous,
        status,
      },
      { Authorization: `Bearer ${jwt}`, authVersion: "2" },
    );
  } catch (err: any) {
    const message = String(err?.message ?? err).toLowerCase();
    if (
      status === undefined &&
      message.includes("recurring donation not found")
    ) {
      return createRecurringDonation(module, jwt, record);
    }
    throw err;
  }
  const id = data?.updateRecurringDonationParams?.id;
  if (id == null) {
    throw new ErrorException(
      "Giveth didn't confirm the recurring donation update",
    );
  }
  return givethId(id, "donation");
}

/** Mark a recurring donation verified once its transaction has confirmed. */
export async function verifyRecurringDonation(
  module: Module,
  jwt: string,
  donationId: number,
): Promise<void> {
  const data = await postGraphql(
    module,
    UPDATE_RECURRING_DONATION_STATUS_MUTATION,
    { donationId, status: "verified" },
    { Authorization: `Bearer ${jwt}`, authVersion: "2" },
  );
  if (
    givethId(data?.updateRecurringDonationStatus?.id, "donation") !== donationId
  ) {
    throw new ErrorException(
      "Giveth didn't confirm the recurring donation status update",
    );
  }
}

const SET_BOOSTINGS_MUTATION = `
mutation SetMultiplePowerBoosting($projectIds: [Int!]!, $percentages: [Float!]!) {
  setMultiplePowerBoosting(projectIds: $projectIds, percentages: $percentages) {
    id
  }
}
`;

export async function setPowerBoostings(
  module: Module,
  jwt: string,
  projectIds: number[],
  percentages: number[],
): Promise<void> {
  const data = await postGraphql(
    module,
    SET_BOOSTINGS_MUTATION,
    { projectIds, percentages },
    { Authorization: `Bearer ${jwt}`, authVersion: "2" },
  );
  const saved = data?.setMultiplePowerBoosting;
  if (!Array.isArray(saved) || !saved.length) {
    throw new ErrorException("Giveth didn't confirm the boost update");
  }
  for (const boost of saved) givethId(boost?.id, "boost");
}
