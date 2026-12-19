import type { TransactionAction } from "@evmcrispr/sdk";
import { rethrowUnanswered } from "@evmcrispr/sdk";
import type { Address, Hex, PublicClient } from "viem";
import {
  getAddress,
  isAddressEqual,
  keccak256,
  parseAbi,
  sliceHex,
} from "viem";

// Canonical Safe v1.5.0 deployments (same address on all supported chains).
// See https://github.com/safe-global/safe-deployments
export const SAFE_PROXY_FACTORY: Address =
  "0x14F2982D601c9458F93bd70B218933A6f8165e7b";
export const SAFE_L2_SINGLETON: Address =
  "0xEdd160fEBBD92E350D4D398fb636302fccd67C7e";
export const SAFE_SINGLETON: Address =
  "0xFf51A5898e281Db6DfC7855790607438dF2ca44b";
export const COMPATIBILITY_FALLBACK_HANDLER: Address =
  "0x3EfCBb83A4A7AfcB4F68D501E2c2203a38be77f4";
export const MULTISEND: Address = "0x218543288004CD07832472D464648173c77D7eB7";
export const MULTISEND_CALL_ONLY: Address =
  "0xA83c336B20401Af773B6219BA5027174338D1836";
/** SafeMigration: delegatecalled by a Safe >=1.3.0 to move it to v1.5.0. */
export const SAFE_MIGRATION: Address =
  "0x6439e7ABD8Bb915A5263094784C5CF561c4172AC";
/** SignMessageLib: delegatecalled to sign a Safe message on-chain. */
export const SIGN_MESSAGE_LIB: Address =
  "0x4FfeF8222648872B3dE295Ba1e49110E61f5b5aa";
/** SafeToL2Setup: delegatecalled from setup() to switch a new Safe to the L2
 *  singleton on every chain but Ethereum mainnet, so it can be created with
 *  the plain singleton, at the same address, everywhere. */
export const SAFE_TO_L2_SETUP: Address =
  "0x900C7589200010D6C6eCaaE5B06EBe653bc2D82a";

export const SENTINEL: Address = "0x0000000000000000000000000000000000000001";

/** The Safe v1.5.0 contracts the module relies on, on one chain. */
export interface SafeDeployment {
  proxyFactory: Address;
  singleton: Address;
  l2Singleton: Address;
  fallbackHandler: Address;
  multiSend: Address;
  multiSendCallOnly: Address;
  migration: Address;
  signMessageLib: Address;
  toL2Setup: Address;
  /** Why a transaction of several calls is refused: set when the MultiSend
   *  of the Safe's own release has no code on the chain (a delegatecall to
   *  an address without code does nothing), or the Safe's release has none. */
  multiSendMissing?: string;
}

/** Safe's own deployment, through the Safe Singleton Factory. */
export const CANONICAL_DEPLOYMENT: SafeDeployment = {
  proxyFactory: SAFE_PROXY_FACTORY,
  singleton: SAFE_SINGLETON,
  l2Singleton: SAFE_L2_SINGLETON,
  fallbackHandler: COMPATIBILITY_FALLBACK_HANDLER,
  multiSend: MULTISEND,
  multiSendCallOnly: MULTISEND_CALL_ONLY,
  migration: SAFE_MIGRATION,
  signMessageLib: SIGN_MESSAGE_LIB,
  toL2Setup: SAFE_TO_L2_SETUP,
};

/** The same v1.5.0 creation bytecode, deployed with a zero salt through the
 *  Arachnid CREATE2 deployer on chains the Safe Singleton Factory never
 *  reached (`contracts:install safe` puts it on one). Identical on every
 *  such chain; `scripts/create2-contracts.ts` lists the bytecode, and the
 *  contracts module's `sync-known-contracts.ts` checks these addresses. */
export const CREATE2_DEPLOYMENT: SafeDeployment = {
  proxyFactory: "0x34aeE8688B23516f9cD8F145D52D5a13080028D2",
  singleton: "0x59CAB03C911eF5Ab4590Bb6c4F00B768C10F09D8",
  l2Singleton: "0x13C1aa76867b98E21c443e5d461f07925C3c2163",
  fallbackHandler: "0x4Ce17b2E86bD577e5c0eC112C3fB96A621C7C0fc",
  multiSend: "0x4faF5C1F98B09F1494bDaf93c85E2A05FbC1e1Bd",
  multiSendCallOnly: "0x756E377D1dcDC33bD973216E64D32bec6aB4b569",
  migration: "0x8feA00BF4b60e9E1912F4D613954d8E3452A8ae9",
  signMessageLib: "0xb4c16b269704AD808Ee0CE09f0bAC4B8917aE8f4",
  toL2Setup: "0xE750f5d88E935bd6fc6c1fEb906A15C5e7476083",
};

/** Both v1.5.0 deployments. Each has the same addresses on every chain it
 *  is on; what differs between chains is which of them a chain holds. */
export const SAFE_DEPLOYMENTS: readonly SafeDeployment[] = [
  CANONICAL_DEPLOYMENT,
  CREATE2_DEPLOYMENT,
];

/** The deployment whose `field` is `address`, of either set. */
export const deploymentWith = (
  field: keyof Omit<SafeDeployment, "multiSendMissing">,
  address: Address,
): SafeDeployment | undefined =>
  SAFE_DEPLOYMENTS.find((d) => isAddressEqual(d[field], address));

/** Whether `address` is `field` of either deployment. */
export const isDeployment = (
  field: keyof Omit<SafeDeployment, "multiSendMissing">,
  address: Address,
) => deploymentWith(field, address) !== undefined;

/**
 * The Safe v1.5.0 contracts to use, read from the chain. For an existing
 * Safe, the deployment of the singleton it points to (slot 0), when it is a
 * v1.5.0 one; otherwise the deployment the chain holds: the canonical one
 * where its singleton has code, else the CREATE2 one where its singleton
 * has code (`contracts:install safe` puts it on a chain), else the canonical
 * one, which the commands then report missing.
 */
export async function safeDeployment(
  client: PublicClient,
  safe?: Address,
): Promise<SafeDeployment> {
  if (safe) {
    const slot = await client.getStorageAt({ address: safe, slot: "0x0" });
    if (slot && slot !== "0x") {
      const singleton = getAddress(sliceHex(slot, 12));
      const own =
        deploymentWith("singleton", singleton) ??
        deploymentWith("l2Singleton", singleton);
      if (own) return own;
    }
  }
  for (const deployment of SAFE_DEPLOYMENTS) {
    const code = await client.getCode({ address: deployment.singleton });
    if (code && code !== "0x") return deployment;
  }
  return CANONICAL_DEPLOYMENT;
}

/** Safe's MultiSend and MultiSendCallOnly of each release, newest first,
 *  with the singletons (plain and L2) of the same deployment and the
 *  `version` they answer to `VERSION()`. A Safe batches through the
 *  MultiSend of its singleton's deployment, as Safe{Wallet} builds it: from
 *  v1.5.0 an entry whose `to` is the zero address calls the Safe itself
 *  (`zeroIsSelf`), before it calls the zero address, and a policy (a guard,
 *  a Roles modifier) set up for a Safe names its release's MultiSend.
 *  Addresses from safe-deployments; the 1.5.0 CREATE2 one is this module's. */
export const MULTISEND_RELEASES: readonly {
  release: string;
  version: string;
  singletons: readonly Address[];
  multiSend: Address;
  multiSendCallOnly: Address;
  zeroIsSelf: boolean;
}[] = [
  {
    release: "1.5.0",
    version: "1.5.0",
    singletons: [SAFE_SINGLETON, SAFE_L2_SINGLETON],
    multiSend: CANONICAL_DEPLOYMENT.multiSend,
    multiSendCallOnly: CANONICAL_DEPLOYMENT.multiSendCallOnly,
    zeroIsSelf: true,
  },
  {
    release: "1.5.0 CREATE2",
    version: "1.5.0",
    singletons: [CREATE2_DEPLOYMENT.singleton, CREATE2_DEPLOYMENT.l2Singleton],
    multiSend: CREATE2_DEPLOYMENT.multiSend,
    multiSendCallOnly: CREATE2_DEPLOYMENT.multiSendCallOnly,
    zeroIsSelf: true,
  },
  {
    release: "1.4.1",
    version: "1.4.1",
    singletons: [
      "0x41675C099F32341bf84BFc5382aF534df5C7461a",
      "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762",
    ],
    multiSend: "0x38869bf66a61cF6bDB996A6aE40D5853Fd43B526",
    multiSendCallOnly: "0x9641d764fc13c8B624c04430C7356C1C7C8102e2",
    zeroIsSelf: false,
  },
  {
    release: "1.4.1 zksync",
    version: "1.4.1",
    singletons: [
      "0xC35F063962328aC65cED5D4c3fC5dEf8dec68dFa",
      "0x610fcA2e0279Fa1F8C00c8c2F71dF522AD469380",
    ],
    multiSend: "0x309D0B190FeCCa8e1D5D8309a16F7e3CB133E885",
    multiSendCallOnly: "0x0408EF011960d02349d50286D20531229BCef773",
    zeroIsSelf: false,
  },
  {
    release: "1.3.0",
    version: "1.3.0",
    singletons: [
      "0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552",
      "0x3E5c63644E683549055b9Be8653de26E0B4CD36E",
    ],
    multiSend: "0xA238CBeb142c10Ef7Ad8442C6D1f9E89e07e7761",
    multiSendCallOnly: "0x40A2aCCbd92BCA938b02010E17A5b8929b49130D",
    zeroIsSelf: false,
  },
  {
    release: "1.3.0 eip155",
    version: "1.3.0",
    singletons: [
      "0x69f4D1788e39c87893C980c06EdF4b7f686e2938",
      "0xfb1bffC9d739B8D520DaF37dF666da4C687191EA",
    ],
    multiSend: "0x998739BFdAAdde7C933B942a68053933098f9EDa",
    multiSendCallOnly: "0xA1dabEF33b3B82c7814B6D82A79e50F4AC44102B",
    zeroIsSelf: false,
  },
  {
    release: "1.3.0 zksync",
    version: "1.3.0",
    singletons: [
      "0xB00ce5CCcdEf57e539ddcEd01DF43a13855d9910",
      "0x1727c2c531cf966f902E5927b98490fDFb3b2b70",
    ],
    multiSend: "0x0dFcccB95225ffB03c6FBB2559B530C2B7C8A912",
    multiSendCallOnly: "0xf220D3b4DFb23C4ade8C88E526C1353AbAcbC38F",
    zeroIsSelf: false,
  },
];

/** Whether `address` is the MultiSend (`multiSend`) or the call-only one
 *  (`multiSendCallOnly`) of any release. */
export const isMultiSend = (
  kind: "multiSend" | "multiSendCallOnly",
  address: Address,
) => MULTISEND_RELEASES.some((r) => isAddressEqual(r[kind], address));

/** Whether the MultiSend (either kind) at `address` sends an entry whose
 *  `to` is the zero address to the Safe itself, as v1.5.0 does. */
export const multiSendZeroIsSelf = (address: Address) =>
  MULTISEND_RELEASES.some(
    (r) =>
      r.zeroIsSelf &&
      (isAddressEqual(r.multiSend, address) ||
        isAddressEqual(r.multiSendCallOnly, address)),
  );

const VERSION_ABI = parseAbi(["function VERSION() view returns (string)"]);

/**
 * The deployment to build a transaction of `safe` (or, without it, one on
 * the client's chain) of `actions` with, choosing the MultiSend as
 * Safe{Wallet} does. Several actions are batched through the MultiSend of
 * the deployment the Safe's singleton (slot 0) belongs to; for a singleton
 * that is none of them, through the first deployment of the Safe's
 * `VERSION()` the chain holds (a Safe before v1.3.0 uses v1.3.0's, the
 * first with a call-only MultiSend). A Safe not created yet, or no Safe, is
 * one of the v1.5.0 deployment `safeDeployment` picks. Where that MultiSend
 * has no code, `multiSendMissing` says so and the batch is refused: a
 * MultiSend of another deployment is not used instead. Only the MultiSend
 * the batch uses is looked for: the call-only one, or the full one when an
 * action is itself a delegatecall.
 */
export async function batchDeployment(
  client: PublicClient,
  actions: readonly TransactionAction[],
  safe?: Address,
): Promise<SafeDeployment> {
  const deployment = await safeDeployment(client, safe);
  if (actions.length < 2) return deployment;
  const kind = actions.some((a) => a.operation === 1)
    ? "multiSend"
    : "multiSendCallOnly";
  const name = kind === "multiSend" ? "MultiSend" : "MultiSendCallOnly";
  const refuse = (multiSendMissing: string): SafeDeployment => ({
    ...deployment,
    multiSendMissing,
  });

  let releases: (typeof MULTISEND_RELEASES)[number][];
  let version = "1.5.0";
  const code = safe ? await client.getCode({ address: safe }) : undefined;
  if (safe && code && code !== "0x") {
    const slot = await client.getStorageAt({ address: safe, slot: "0x0" });
    const singleton =
      slot && slot !== "0x" ? getAddress(sliceHex(slot, 12)) : undefined;
    const own =
      singleton &&
      MULTISEND_RELEASES.find((r) =>
        r.singletons.some((s) => isAddressEqual(s, singleton)),
      );
    if (own) {
      releases = [own];
      version = own.version;
    } else {
      try {
        version = await client.readContract({
          address: safe,
          abi: VERSION_ABI,
          functionName: "VERSION",
        });
      } catch (err) {
        rethrowUnanswered(err);
        return refuse(
          `${safe} does not answer VERSION(), so the MultiSend of its release is not known and several calls can't be made in one Safe transaction`,
        );
      }
      const [major, minor] = version.split(".").map(Number);
      const lookup = major === 1 && minor < 3 ? "1.3.0" : version;
      releases = MULTISEND_RELEASES.filter((r) => r.version === lookup);
    }
  } else {
    releases = MULTISEND_RELEASES.filter((r) =>
      isAddressEqual(r[kind], deployment[kind]),
    );
  }

  for (const release of releases) {
    const code = await client.getCode({ address: release[kind] });
    if (code && code !== "0x")
      return {
        ...deployment,
        multiSend: release.multiSend,
        multiSendCallOnly: release.multiSendCallOnly,
      };
  }
  return refuse(
    releases.length === 0
      ? `Safe v${version} has no ${name} this module knows, so several calls can't be made in one Safe transaction: send them one per transaction, or upgrade the Safe`
      : `the Safe v${version} ${name} (${releases.map((r) => r[kind]).join(" or ")}) has no code on this chain, so several calls can't be made in one Safe transaction: send them one per transaction`,
  );
}

/** Official L2 singletons of every supported version, canonical and
 *  eip155/CREATE2 variants: a Safe on one of them upgrades to the v1.5.0 L2
 *  singleton, any other to the plain one (as Safe{Wallet} decides). */
export const KNOWN_L2_SINGLETONS: Address[] = [
  "0x3E5c63644E683549055b9Be8653de26E0B4CD36E", // 1.3.0
  "0xfb1bffC9d739B8D520DaF37dF666da4C687191EA", // 1.3.0 eip155
  "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762", // 1.4.1
  "0x76667330c237Fb40f28d74563cdAAae4b06C23Ec", // 1.4.1 CREATE2 (EEZ)
  SAFE_L2_SINGLETON,
  CREATE2_DEPLOYMENT.l2Singleton,
];
/** Official CompatibilityFallbackHandlers: an upgrade replaces one of them
 *  (or none) with the v1.5.0 handler, and keeps any custom handler. */
export const KNOWN_FALLBACK_HANDLERS: Address[] = [
  "0xf48f2B2d2a534e402487b3ee7C18c33Aec0Fe5e4", // 1.3.0
  "0x017062a1dE2FE6b99BE3d9d37841FeD19F573804", // 1.3.0 eip155
  "0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99", // 1.4.1
  "0xcB4a8d3609A7CCa2D9c063a742f75c899BF2f7b5", // 1.4.1 CREATE2 (EEZ)
  COMPATIBILITY_FALLBACK_HANDLER,
  CREATE2_DEPLOYMENT.fallbackHandler,
];

/** Official singletons of every supported version, plain and L2: a proxy
 *  on any other runs code the review does not know. */
export const KNOWN_SINGLETONS: Address[] = [
  "0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552", // 1.3.0
  "0x69f4D1788e39c87893C980c06EdF4b7f686e2938", // 1.3.0 eip155
  "0x41675C099F32341bf84BFc5382aF534df5C7461a", // 1.4.1
  SAFE_SINGLETON,
  CREATE2_DEPLOYMENT.singleton,
  ...KNOWN_L2_SINGLETONS,
];

/** keccak256 of the SafeProxy runtime code each official factory creates
 *  (the singleton lives in slot 0, not in the code): 1.3.0 (canonical and
 *  eip155), 1.4.1, and 1.5.0 (canonical and CREATE2, one build). */
export const SAFE_PROXY_CODE_HASHES: Hex[] = [
  "0xb89c1b3bdf2cf8827818646bce9a8f6e372885f8c55e5c07acbd307cb133b000",
  "0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c",
  "0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f",
];

/** Whether `address` is a Safe: an official SafeProxy whose singleton is an
 *  official one, so its approveHash is the Safe's. */
export async function isKnownSafe(
  client: PublicClient,
  address: Address,
): Promise<boolean> {
  const [code, slot] = await Promise.all([
    client.getCode({ address }),
    client.getStorageAt({ address, slot: "0x0" }),
  ]);
  if (!code || code === "0x" || !slot || slot === "0x") return false;
  if (!SAFE_PROXY_CODE_HASHES.includes(keccak256(code))) return false;
  const singleton = getAddress(sliceHex(slot, 12));
  return KNOWN_SINGLETONS.some((s) => isAddressEqual(s, singleton));
}

// Zodiac (gnosisguild) canonical deployments.
// See https://github.com/gnosisguild/zodiac/blob/master/src/contracts.ts
export const MODULE_PROXY_FACTORY: Address =
  "0x000000000000aDdB49795b0f9bA5BC298cDda236";
// Non-faulty mastercopy versions, newest first. Not every version is
// deployed on every chain, so installers pick the first candidate with
// code on the current chain (v1.1.0 Delay and v2.1.0 Roles are flagged
// FAULTY upstream and deliberately excluded).
export const DELAY_MASTERCOPIES: Address[] = [
  "0x824175b945838d127c1ca83cbce11d8e44f6df01", // Delay v1.1.1
  "0xd54895B1121A2eE3f37b502F507631FA1331BED6", // Delay v1.0.1
];
export const ROLES_MASTERCOPIES: Address[] = [
  "0xf2964ce6161ce0e75964fe7927ce114cb0b283d5", // Roles v2.1.1
];
export const SCOPE_GUARD_MASTERCOPIES: Address[] = [
  "0xeF27fcd3965a866b22Fb2d7C689De9AB7e611f1F", // ScopeGuard v1.0.0
];

// Guard address storage slot: keccak256("guard_manager.guard.address")
export const GUARD_STORAGE_SLOT =
  "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8" as const;

// Module guard address storage slot (Safe >=1.5.0):
// keccak256("module_manager.module_guard.address")
export const MODULE_GUARD_STORAGE_SLOT =
  "0xb104e0b93118902c651344349b610029d694cfdec91c589c91ebafbcd0289947" as const;

// Singleton address storage slot: a Safe proxy keeps its implementation
// in slot 0.
export const SINGLETON_STORAGE_SLOT =
  "0x0000000000000000000000000000000000000000000000000000000000000000" as const;

// Fallback handler address storage slot:
// keccak256("fallback_manager.handler.address")
export const FALLBACK_HANDLER_STORAGE_SLOT =
  "0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5" as const;

// ERC-165 ids setGuard/setModuleGuard require (GS300/GS301 otherwise).
export const TRANSACTION_GUARD_INTERFACE_ID = "0xe6d7a83a" as const;
export const MODULE_GUARD_INTERFACE_ID = "0x58401ed8" as const;

// EIP-3770 chain short names used by the Safe web UI and, unless
// TX_SERVICE_SLUGS overrides them, the Safe Transaction Service path
// (https://api.safe.global/tx-service/{shortName}).
export const CHAIN_SHORT_NAMES = new Map<number, string>([
  [1, "eth"],
  [10, "oeth"],
  [56, "bnb"],
  [100, "gno"],
  [130, "unichain"],
  [137, "matic"],
  [146, "sonic"],
  [324, "zksync"],
  [5000, "mantle"],
  [8453, "base"],
  [42161, "arb1"],
  [42220, "celo"],
  [43114, "avax"],
  [59144, "linea"],
  [534352, "scr"],
  [11155111, "sep"],
  [84532, "basesep"],
]);

// Transaction Service paths that diverge from the EIP-3770 short name
// (per safe-config.safe.global/api/v1/chains/{id}/ transactionService).
export const TX_SERVICE_SLUGS = new Map<number, string>([[137, "pol"]]);
