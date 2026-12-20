import type { Address, Hex } from "viem";
import type { ProofFrameReview } from "./proof-review";

const specCommit = "c1f411a6865502735085d31db56703b33103ff21";

/** A codec revision, without any verified compatible deployment. */
export const proofFrameCandidate = Object.freeze({
  id: `eip8141-proof-${specCommit}`,
  specCommit,
  vectors: `https://github.com/ethereum/EIPs/blob/${specCommit}/assets/eip-8141/transaction-hash-vectors.json`,
  vectorsSha256:
    "33f051bd585dd38e52647605f652e9414e47ebf6448b02f866c6f79e38736874",
  provisionalVerifiers: Object.freeze({
    secp256k1: "0x00000000000000000000000000000000000081a1",
    leanSPHINCS: "0x00000000000000000000000000000000000081a3",
  }),
  chainId: null,
  genesisHash: null,
  fixtureRelease: null,
  fork: null,
  rpcMethods: null,
} as const);

const leanVerifierGas = 21200n;
export const leanSphincs = Object.freeze({
  verifier: proofFrameCandidate.provisionalVerifiers.leanSPHINCS,
  publicKeyBytes: 36,
  signatureBytes: 5646,
  verifierGas: leanVerifierGas,
  executionGas: leanVerifierGas + 100n, // Warm entry access
} as const);

/** Historical, incompatible release. See the pinned network sources in README. */
export const jointDevnet0 = Object.freeze({
  id: "hegota-devnet-0",
  specCommit: "2a8d5a46622e01fe04eb602965c33fdd1cc6d57f",
  fixtureRelease: "tests-hegota-devnet@v0.1.0",
  fixtureCommit: "58942c65b3f1e13b4fc513d5a0b0ab22455ae252",
  chainId: 705632405n,
  genesisHash:
    "0x5007c225d6a8656c8d3e01ec3cfa9823490b8df1f5e3835999162d7bfc48a758",
  fork: Object.freeze({
    name: "Bogota",
    timestamp: 1797254880n,
    hezeEpoch: 20,
  }),
  rpcMethods: null,
} as const);

/** Joint draft profiles cannot use the ethrex serializer, even from JS. */
export function requireLegacyProfile(
  chainId: number | string | undefined,
  profile: { id: string },
) {
  if (
    Number(chainId) === Number(jointDevnet0.chainId) ||
    chainId === jointDevnet0.id ||
    profile.id === jointDevnet0.id
  )
    throw new Error(
      "Joint Devnet 0 is unsupported by the legacy frame serializer",
    );
  if (
    chainId === proofFrameCandidate.id ||
    profile.id === proofFrameCandidate.id
  )
    throw new Error(
      "Unsupported offline proof frame profile for the legacy serializer",
    );
}

/** Trusted host configuration, established out of band for this exact revision. */
export interface ProofFrameDeployment {
  profileId: typeof proofFrameCandidate.id;
  specCommit: typeof specCommit;
  fixtureRelease: string;
  chainId: bigint;
  genesisHash: Hex;
  fork: { name: string; timestamp: bigint };
  /** Verifiers the host checked against this release, including custom contracts. */
  verifiers: readonly Address[];
  rpcMethods: readonly string[];
}

const legacyIds = [
  1337n,
  3151908n,
  81411n,
  81412n,
  81413n,
  jointDevnet0.chainId,
];
const requiredMethods = ["eth_chainId", "eth_getBlockByNumber"];

function identifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[\w./:@+-]+$/.test(value) &&
    !/^(?:unknown|unverified|unsupported|latest|tbd)$/i.test(value)
  );
}

/** Snapshot before the first RPC read. A deployment never comes from transaction data. */
export function pinDeployment(
  review: ProofFrameReview,
  trusted: ProofFrameDeployment,
) {
  return pinRequirements(
    trusted,
    review.request.chainId,
    review.proofs.map(({ verifier }) => verifier),
  );
}

/** Check a host deployment before the reference account exists. */
export async function verifyProofFrameDeployment(
  trusted: ProofFrameDeployment,
  chainId: bigint,
  request: ProofFrameRpc,
  verifier: Address,
) {
  if (
    typeof verifier !== "string" ||
    !Object.values(proofFrameCandidate.provisionalVerifiers).some(
      (v) => v === verifier.toLowerCase(),
    )
  )
    throw new Error("Unsupported protocol verifier");
  await checkDeployment(pinRequirements(trusted, chainId, [verifier]), request);
}

export async function verifySecp256k1Deployment(
  trusted: ProofFrameDeployment,
  chainId: bigint,
  request: ProofFrameRpc,
) {
  await verifyProofFrameDeployment(
    trusted,
    chainId,
    request,
    proofFrameCandidate.provisionalVerifiers.secp256k1,
  );
}

function pinRequirements(
  trusted: ProofFrameDeployment,
  expectedChain: bigint,
  requiredVerifiers: readonly Address[],
) {
  const pin = structuredClone(trusted);
  if (
    !pin ||
    pin.profileId !== proofFrameCandidate.id ||
    pin.specCommit !== specCommit ||
    Object.keys(pin).some(
      (key) =>
        ![
          "profileId",
          "specCommit",
          "fixtureRelease",
          "chainId",
          "genesisHash",
          "fork",
          "verifiers",
          "rpcMethods",
        ].includes(key),
    )
  )
    throw new Error("Unsupported proof frame profile or revision");
  const { fixtureRelease, chainId, genesisHash, fork, verifiers, rpcMethods } =
    pin;
  if (
    !identifier(fixtureRelease) ||
    fixtureRelease.toLowerCase().includes(jointDevnet0.fixtureCommit) ||
    fixtureRelease.toLowerCase().includes(jointDevnet0.fixtureRelease) ||
    fixtureRelease.toLowerCase().includes(jointDevnet0.id)
  )
    throw new Error("Missing or incompatible proof frame fixture release");
  if (chainId !== expectedChain || chainId <= 0n || legacyIds.includes(chainId))
    throw new Error("Unsupported proof frame chain");
  if (
    typeof genesisHash !== "string" ||
    !/^0x[0-9a-fA-F]{64}$/.test(genesisHash) ||
    /^0x0+$/.test(genesisHash) ||
    genesisHash.toLowerCase() === jointDevnet0.genesisHash
  )
    throw new Error("Missing or incompatible proof frame genesis");
  if (
    !identifier(fork?.name) ||
    typeof fork.timestamp !== "bigint" ||
    fork.timestamp < 0n
  )
    throw new Error("Missing proof frame fork");
  if (
    !Array.isArray(rpcMethods) ||
    !requiredMethods.every((method) => rpcMethods.includes(method))
  )
    throw new Error("Missing required proof frame RPC methods");
  if (
    !Array.isArray(verifiers) ||
    !verifiers.every(
      (v) => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v),
    ) ||
    !requiredVerifiers.every((verifier) =>
      verifiers.some((v) => v.toLowerCase() === verifier.toLowerCase()),
    )
  )
    throw new Error("Unsupported proof frame verifier");
  return pin;
}

type Read =
  | { method: "eth_chainId"; params: [] }
  | { method: "eth_getBlockByNumber"; params: ["0x0" | "latest", false] };

export type ProofFrameRpc = (request: Read) => Promise<unknown>;

function quantity(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,63})$/.test(value)
  )
    throw new Error("Invalid proof frame RPC quantity");
  return BigInt(value);
}

async function read(request: ProofFrameRpc, input: Read) {
  const { method } = input;
  try {
    return await request(input);
  } catch (error) {
    // Transport errors can include the endpoint, credentials and response body.
    const failure = new Error(`Proof frame RPC read failed (${method})`);
    if (error instanceof Error && error.name === "AbortError")
      failure.name = "AbortError";
    throw failure;
  }
}

/** Use raw, uncached reads. A timestamp checks activation under the trusted schedule. */
export async function checkDeployment(
  pin: ProofFrameDeployment,
  request: ProofFrameRpc,
) {
  const chainId = await read(request, { method: "eth_chainId", params: [] });
  if (quantity(chainId) !== pin.chainId)
    throw new Error("Proof frame chain ID mismatch");
  const genesis = (await read(request, {
    method: "eth_getBlockByNumber",
    params: ["0x0", false],
  })) as { number?: unknown; hash?: unknown } | null;
  const hash = genesis?.hash;
  if (
    genesis?.number !== "0x0" ||
    typeof hash !== "string" ||
    hash.toLowerCase() !== pin.genesisHash.toLowerCase()
  )
    throw new Error("Proof frame genesis mismatch");
  const latest = (await read(request, {
    method: "eth_getBlockByNumber",
    params: ["latest", false],
  })) as { timestamp?: unknown } | null;
  if (quantity(latest?.timestamp) < pin.fork.timestamp)
    throw new Error("Proof frame fork inactive");
}
