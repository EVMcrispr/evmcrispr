import type { ModuleAction } from "@evmcrispr/sdk";
import {
  pinAccountReads,
  verifyErc8286,
} from "@evmcrispr/sdk/onchain/compiler";
import { type Devnet0Review, jointDevnet0 } from "@evmcrispr/viem-frames";
import {
  type Address,
  createPublicClient,
  type Hex,
  http,
  isAddressEqual,
  numberToHex,
  type PublicClient,
  toFunctionSelector,
  zeroHash,
} from "viem";
import { frameAccount8286Abi } from "./contracts/artifacts";
import { devnet0AccountReview } from "./devnet0-account";
import { devnet0FrameAccount } from "./devnet0-validator";
import type { ProofActionData, ProofIntent } from "./frame-action";
import { checkedDirect, checkSigner, deployed } from "./reference-checks";
import { moduleSelectors } from "./validator-change";

export interface Devnet0FixtureConfig {
  format: "devnet0-local";
  rpcUrl: string;
  publicKey: Hex;
  deployment: { chainId: typeof jointDevnet0.chainId; genesisHash: Hex };
}

/** Only these public fields can cross into the interpreter. Rebuild all code
 * and identity pins from the reference deployment, never from supplied profiles. */
export function snapshotDevnet0Fixture(
  input: Devnet0FixtureConfig,
): Devnet0FixtureConfig {
  const {
    format,
    rpcUrl,
    publicKey,
    deployment: { chainId, genesisHash },
  } = input;
  if (
    format !== "devnet0-local" ||
    typeof rpcUrl !== "string" ||
    !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?\/?$/.test(
      rpcUrl,
    ) ||
    new URL(rpcUrl).port === "0" ||
    chainId !== jointDevnet0.chainId ||
    typeof genesisHash !== "string" ||
    !/^0x[0-9a-fA-F]{64}$/.test(genesisHash) ||
    genesisHash === zeroHash ||
    genesisHash.toLowerCase() === jointDevnet0.genesisHash
  )
    throw Error("Invalid local Devnet 0 fixture");
  devnet0FrameAccount({ publicKey });
  return {
    format,
    rpcUrl: new URL(rpcUrl).origin,
    publicKey,
    deployment: { chainId, genesisHash },
  };
}

export async function verifyFixtureNetwork(
  input: Devnet0FixtureConfig,
  signal?: AbortSignal,
): Promise<PublicClient> {
  signal?.throwIfAborted();
  const { rpcUrl, deployment } = snapshotDevnet0Fixture(input);
  const rpc = createPublicClient({
    cacheTime: 0,
    ccipRead: false,
    transport: http(rpcUrl, {
      retryCount: 0,
      fetchOptions: {
        redirect: "error",
        credentials: "omit",
        cache: "no-store",
      },
    }),
  });
  const [chain, genesis] = await Promise.all([
    rpc.request({ method: "eth_chainId" }, { signal }),
    rpc.request(
      { method: "eth_getBlockByNumber", params: ["0x0", false] },
      { signal },
    ),
  ]);
  signal?.throwIfAborted();
  if (
    chain !== numberToHex(deployment.chainId) ||
    genesis?.number !== "0x0" ||
    genesis.hash?.toLowerCase() !== deployment.genesisHash.toLowerCase()
  )
    throw Error("Devnet 0 fixture network changed");
  return rpc;
}

export function requireDevnet0Account(
  { publicKey }: Devnet0FixtureConfig,
  account: Address,
  chainId: number,
) {
  const ref = devnet0FrameAccount({ publicKey });
  if (chainId !== ref.profile.chainId || !isAddressEqual(account, ref.account))
    throw Error("Expected the configured Devnet 0 fixture account and chain");
  return ref;
}

// Forbid account writes and nested execution while still allowing an unknown
// selector to exercise the account's revert path in a simulated atomic batch.
const management = [
  ...moduleSelectors,
  toFunctionSelector("execute(bytes32,bytes)"),
  toFunctionSelector("executeFromExecutor(bytes32,bytes)"),
];

function requireDirectCalls({ body, plans }: ProofIntent, account: Address) {
  if (
    !Array.isArray(plans) ||
    plans.length ||
    body.some((f) => f.mode !== "sender")
  )
    throw Error("Expected direct Devnet 0 SENDER calls");
  for (const f of body) {
    if (
      isAddressEqual(f.target ?? account, account) &&
      management.some(
        (selector) => f.data.slice(0, 10).toLowerCase() === selector,
      )
    )
      throw Error("Account management is disabled in this fixture");
  }
}

export function fixtureReview(data: ProofActionData): Devnet0Review {
  const { selection: s } = data;
  if (
    data.format !== "devnet0-local" ||
    data.lifecycle ||
    s.route !== 0 ||
    s.scheme !== "leanSPHINCS"
  )
    throw Error("Unsupported Devnet 0 fixture action");
  requireDirectCalls(data, s.account);
  const review = devnet0AccountReview({ publicKey: s.signer }, data);
  if (
    !isAddressEqual(review.request.sender, s.account) ||
    review.request.chainId !== BigInt(s.chainId)
  )
    throw Error("Devnet 0 account differs from the selected signer");
  return review;
}

export async function checkDevnet0Action(
  config: Devnet0FixtureConfig,
  action: Pick<ModuleAction<ProofIntent>, "from" | "chainId" | "data">,
  signal?: AbortSignal,
): Promise<ProofActionData> {
  const { from, chainId } = action;
  const data = structuredClone(action.data);
  const ref = requireDevnet0Account(config, from, chainId);
  const { account, profile, validator } = ref;
  requireDirectCalls(data, account);
  const network = `Simulated Devnet 0, local genesis ${config.deployment.genesisHash}`;
  if (
    ("network" in data && data.network !== network) ||
    ("format" in data && data.format !== "devnet0-local") ||
    ("lifecycle" in data && data.lifecycle !== undefined)
  )
    throw Error("Unexpected Devnet 0 fixture action");
  const rpc = await verifyFixtureNetwork(config, signal);
  const { client, blockNumber } = await pinAccountReads(rpc, chainId, signal);
  const selection = await verifyErc8286(rpc, {
    chainId,
    account,
    profile,
    validator: data.validator,
    frames: data.body.map((f) => ({ mode: 2, flags: f.atomic ? 4 : 0 })),
    signal,
  });
  if (
    !(await checkedDirect(client, account, "account")) ||
    !(await deployed(client, ref.validatorHelper, ref.validatorHelperHash))
  )
    throw Error("Missing Devnet 0 fixture account or validator helper");
  // An explicit validator can pass capability checks alongside other
  // authorities. This disposable fixture has exactly one and no executors.
  const target = { address: account, abi: frameAccount8286Abi };
  const [validators, executorCount] = await Promise.all([
    client.readContract({ ...target, functionName: "getFrameValidators" }),
    client.readContract({ ...target, functionName: "executorCount" }),
  ]);
  if (
    validators.length !== 1 ||
    !isAddressEqual(validators[0]!, validator) ||
    executorCount !== 0n
  )
    throw Error("Devnet 0 fixture account configuration changed");
  await checkSigner(client, account, validator, ref.initData);
  const block = numberToHex(BigInt(blockNumber));
  const [current, pending, balance, height] = await Promise.all([
    rpc.request(
      { method: "eth_getTransactionCount", params: [account, block] },
      { signal },
    ),
    rpc.request(
      { method: "eth_getTransactionCount", params: [account, "pending"] },
      { signal },
    ),
    client.getBalance({ address: account }),
    rpc.request({ method: "eth_blockNumber" }, { signal }),
  ]);
  signal?.throwIfAborted();
  if (
    height !== block ||
    typeof current !== "string" ||
    !/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,15})$/.test(current) ||
    current !== pending ||
    ("nonce" in data && data.nonce !== BigInt(current))
  )
    throw Error("Invalid or stale Devnet 0 fixture block or nonce");
  const { body, plans, validator: requested, verifyGas, fees } = data;
  const checked: ProofActionData = {
    body,
    plans,
    validator: requested,
    verifyGas,
    fees,
    format: "devnet0-local",
    selection,
    nonce: BigInt(current),
    network,
  };
  fixtureReview(checked);
  if (balance < body.reduce((sum, f) => sum + f.value, fees.maxFeeWei))
    throw Error("Insufficient Devnet 0 account balance for fee cap and calls");
  return checked;
}
