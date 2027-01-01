import {
  FALLBACK_HANDLER_STORAGE_SLOT,
  getGuard,
  getOwners,
  getSlotAddress,
  getThreshold,
  MODULE_GUARD_STORAGE_SLOT,
  SINGLETON_STORAGE_SLOT,
} from "@evmcrispr/module-safe/transactions";
import { ErrorException, rethrowUnanswered } from "@evmcrispr/sdk";
import { COMPOSABLE_EXECUTOR_ADDRESS } from "@evmcrispr/sdk/onchain";
import {
  ERC7579_BATCH_MODE,
  ERC7579_SINGLE_MODE,
  ERC7579_SMART_ABI,
  erc7579Profile,
  inspectErc8286,
  inspectProtocolMigration,
  pinAccountReads,
  readAccountCode,
} from "@evmcrispr/sdk/onchain/compiler";
import {
  type Address,
  getAddress,
  type Hex,
  isAddressEqual,
  keccak256,
  type PublicClient,
  parseAbi,
  sliceHex,
  zeroAddress,
} from "viem";

import { migrationEvidence } from "./migration";
import {
  type AccountBuild,
  checkEntryPoint,
  checkProxy,
  checkSafe,
  checkValidator,
  implementationValidator,
  k1Hash,
  Unsupported,
} from "./runtime";

const implementationSlot =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

// A failed probe is distinct from an explicit negative answer.
async function probe<T>(read: Promise<T>) {
  try {
    return await read;
  } catch (error) {
    rethrowUnanswered(error);
    return undefined;
  }
}

async function hasCode(client: PublicClient, address: Address) {
  const code = await client.getCode({ address });
  return !!code && code !== "0x";
}

function accountId(client: PublicClient, address: Address) {
  return probe(
    client.readContract({
      address,
      abi: ERC7579_SMART_ABI,
      functionName: "accountId",
    }),
  );
}

// Safe7579 keeps a linked list per Safe for each module type. An untouched
// head points to zero. An initialized empty list points back to its sentinel.
const sentinel = "0x0000000000000000000000000000000000000001";
async function adapterPages(
  client: PublicClient,
  address: Address,
  account?: Address,
) {
  const abi = parseAbi([
    "function getValidatorsPaginated(address,uint256) view returns (address[],address)",
    "function getExecutorsPaginated(address,uint256) view returns (address[],address)",
  ]);
  return Promise.all(
    (["getValidatorsPaginated", "getExecutorsPaginated"] as const).map(
      (functionName) =>
        probe(
          client.readContract({
            address,
            account,
            abi,
            functionName,
            args: [sentinel, 1n],
          }),
        ),
    ),
  );
}

// Before setup the current fallback handler cannot report the new adapter's
// state. Read the pinned Ethereum adapter directly with the Safe as caller.
// initializeAccount([], ...) preserves independently initialized validators.
async function setupAdapterFresh(client: PublicClient, safe: Address) {
  const address = "0x7579f2ad53b01c3d8779fe17928e0d48885b0003";
  const code = await client.getCode({ address });
  if (
    !code ||
    keccak256(code) !==
      "0xc9c3866bdfbdb586211254dbe457aa3d1c9fd1acf1bbaa36e4c86c3ebc156b69"
  )
    return null;
  const target = { address, account: safe, abi: stateAbi } as const;
  const [pages, ...hooks] = await Promise.all([
    adapterPages(client, address, safe),
    probe(client.readContract({ ...target, functionName: "getActiveHook" })),
    probe(
      client.readContract({
        ...target,
        functionName: "getPrevalidationHook",
        args: [8n],
      }),
    ),
    probe(
      client.readContract({
        ...target,
        functionName: "getPrevalidationHook",
        args: [9n],
      }),
    ),
  ]);
  if (pages.some((page) => !page) || hooks.some((hook) => !hook)) return null;
  return (
    pages.every((page) => page?.[0].length === 0 && page[1] === zeroAddress) &&
    hooks.every((hook) => hook === zeroAddress)
  );
}

// Once installed, read through the proxy so the adapter sees the Safe as msg.sender.
async function safe7579Initialized(client: PublicClient, address: Address) {
  const pages = await adapterPages(client, address);
  if (pages.some((page) => page?.[1] === zeroAddress)) return false;
  if (pages.some((page) => !page)) return null;
  return true;
}

async function inspectSafe(
  client: PublicClient,
  address: Address,
  warnings: string[],
  reportedSafe7579: boolean,
  chainId: number,
) {
  // A Safe forwards accountId() to its fallback handler. Even without
  // an answer, the proxy slot and native owner views can identify a candidate.
  const [singleton, owners, threshold] = await Promise.all([
    probe(getSlotAddress(client, address, SINGLETON_STORAGE_SLOT)),
    probe(getOwners(client, address)),
    probe(getThreshold(client, address)),
  ]);
  const plausible =
    singleton &&
    singleton !== zeroAddress &&
    owners &&
    threshold &&
    threshold <= BigInt(owners.length);
  if (!reportedSafe7579 && !plausible) return null;
  const [guard, moduleGuard, handler] = await Promise.all([
    probe(getGuard(client, address)),
    probe(getGuard(client, address, MODULE_GUARD_STORAGE_SLOT)),
    probe(getSlotAddress(client, address, FALLBACK_HANDLER_STORAGE_SLOT)),
  ]);
  if (!plausible || !guard || !moduleGuard)
    warnings.push("Incomplete Safe state");

  const handlerDeployed =
    handler && handler !== zeroAddress ? await hasCode(client, handler) : null;
  const handlerAccountId =
    handler && handlerDeployed
      ? ((await accountId(client, handler)) ?? null)
      : null;
  let adapterEnabled: boolean | null = null;
  let adapterInitialized: boolean | null = null;
  if (!handler) warnings.push("Safe fallback handler unknown");
  else if (handler === zeroAddress) {
    if (reportedSafe7579) warnings.push("Missing Safe fallback handler");
  } else if (!handlerDeployed)
    warnings.push("Fallback handler has no deployed code");
  else if (reportedSafe7579) {
    if (
      !handlerAccountId ||
      erc7579Profile(handlerAccountId)?.family !== "Safe7579"
    )
      warnings.push("Unexpected fallback handler accountId");
    else {
      adapterInitialized = await safe7579Initialized(client, address);
      if (adapterInitialized === null)
        warnings.push("Safe7579 adapter initialization unknown");
      else if (!adapterInitialized)
        warnings.push("Safe7579 adapter not initialized");
      adapterEnabled =
        (await probe(
          client.readContract({
            address,
            abi: parseAbi([
              "function isModuleEnabled(address) view returns (bool)",
            ]),
            functionName: "isModuleEnabled",
            args: [handler],
          }),
        )) ?? null;
      if (adapterEnabled === null)
        warnings.push("Safe7579 adapter module status unknown");
      else if (!adapterEnabled)
        warnings.push("Safe7579 adapter not enabled as Safe module");
    }
  }
  return {
    singleton: singleton ?? null,
    owners: owners ?? null,
    threshold: threshold?.toString() ?? null,
    guard: guard ?? null,
    moduleGuard: moduleGuard ?? null,
    fallbackHandler: handler ?? null,
    handlerDeployed,
    handlerAccountId,
    adapterEnabled,
    adapterInitialized,
    setupAdapterFresh:
      !reportedSafe7579 && chainId === 1
        ? await setupAdapterFresh(client, address)
        : null,
  };
}

async function observe(
  client: PublicClient,
  chainId: number,
  address: Address,
  code: Hex | undefined,
) {
  const deployed = !!code && code !== "0x";

  const id = deployed ? ((await accountId(client, address)) ?? null) : null;
  const profile = id ? erc7579Profile(id) : undefined;
  const warnings: string[] = [];
  if (!code) warnings.push("Missing or malformed account code response");
  else if (!deployed) warnings.push("Account has no deployed code");
  else if (!id) warnings.push("Missing or unreadable accountId");
  else if (!profile) warnings.push("Unknown account profile");

  const target = { address, abi: ERC7579_SMART_ABI };
  const mode = (value: Hex) =>
    probe(
      client.readContract({
        ...target,
        functionName: "supportsExecutionMode",
        args: [value],
      }),
    );
  const [entryPoint, single, batch, installed] = profile
    ? await Promise.all([
        probe(client.readContract({ ...target, functionName: profile.getter })),
        mode(ERC7579_SINGLE_MODE),
        mode(ERC7579_BATCH_MODE),
        probe(
          client.readContract({
            ...target,
            functionName: "isModuleInstalled",
            args: [2n, COMPOSABLE_EXECUTOR_ADDRESS, "0x"],
          }),
        ),
      ])
    : [];
  const entryPointDeployed = entryPoint
    ? entryPoint !== zeroAddress && (await hasCode(client, entryPoint))
    : null;
  if (profile) {
    if (!entryPoint) warnings.push("EntryPoint unknown");
    else if (!entryPointDeployed)
      warnings.push("EntryPoint has no deployed code");
    if (single === undefined) warnings.push("Reverting single mode unknown");
    if (batch === undefined) warnings.push("Reverting batch mode unknown");
    if (installed === undefined)
      warnings.push("Type-2 composable executor status unknown");
  }
  const isSafe = profile?.family === "Safe7579";
  const safe =
    deployed && (!profile || isSafe)
      ? await inspectSafe(client, address, warnings, isSafe, chainId)
      : null;
  const implementation =
    profile && !isSafe
      ? await probe(getSlotAddress(client, address, implementationSlot))
      : null;
  return {
    address,
    chainId,
    deployed,
    accountId: id,
    family: profile?.family ?? null,
    implementation:
      implementation && implementation !== zeroAddress ? implementation : null,
    entryPoint: entryPoint ?? null,
    entryPointDeployed,
    modes: { single: single ?? null, batch: batch ?? null },
    executor: {
      address: COMPOSABLE_EXECUTOR_ADDRESS,
      installed: installed ?? null,
    },
    safe,
    warnings,
  };
}

type Observations = Awaited<ReturnType<typeof observe>>;
export interface VerifiedAccount {
  address: Address;
  chainId: number;
  family: NonNullable<Observations["family"]>;
  accountId: string;
  implementation: Address;
  adapter: Address | null;
  entryPoint: Address;
  entryPointVersion: "0.7";
  authority: "kernel-ecdsa" | "nexus-k1" | "safe-k1" | "safe-owners";
  validator: Address | null;
  signers: readonly Address[];
  threshold: number;
}

const stateAbi = parseAbi([
  "function rootValidator() view returns (bytes21)",
  "function validationConfig(bytes21) view returns (uint32,address)",
  "function validNonceFrom() view returns (uint32)",
  "function getActiveHook() view returns (address)",
  "function getPrevalidationHook(uint256) view returns (address)",
  "function getImplementation() view returns (address)",
  "function isInitialized() view returns (bool)",
  "function isInitialized(address) view returns (bool)",
  "function getOwner(address) view returns (address)",
  "function ecdsaValidatorStorage(address) view returns (address)",
]);

// Keep the probes already made on the way to attestation, even if a hook
// or a permission root prevents the selected profile from being verified.
interface ObservedControls {
  rootValidator: Hex | null;
  hooks: {
    execution: Address | null;
    validation: Address | null;
    root: Address | null;
  };
}

async function attest(
  client: PublicClient,
  report: Observations,
  controls: ObservedControls,
  code: Hex | undefined,
  requested?: Address,
): Promise<{ profile: VerifiedAccount; build: AccountBuild }> {
  const { address, chainId, family, accountId, entryPoint, safe, modes } =
    report;
  if (!family || !accountId || !code)
    throw new Unsupported(report.warnings[0] ?? "Unknown profile");
  const proxyHash = checkProxy(family, code);
  if (!entryPoint || !report.entryPointDeployed)
    throw new Unsupported("Missing EntryPoint");
  if (!modes.single || !modes.batch)
    throw new Unsupported("Missing reverting execution mode");
  await checkEntryPoint(client, entryPoint);
  const implementation = safe?.singleton ?? report.implementation;
  if (!implementation || implementation === zeroAddress)
    throw new Unsupported("Missing implementation or Safe singleton");
  const common = {
    address,
    chainId,
    family,
    accountId,
    implementation,
    adapter: safe?.fallbackHandler ?? null,
    entryPoint,
    entryPointVersion: "0.7",
  } as const;
  const target = { address, abi: stateAbi };
  const installed = (validator: Address) =>
    client.readContract({
      address,
      abi: ERC7579_SMART_ABI,
      functionName: "isModuleInstalled",
      args: [1n, validator, "0x"],
    });
  if (family !== "Kernel") {
    controls.hooks.execution = await client.readContract({
      ...target,
      functionName: "getActiveHook",
    });
    if (controls.hooks.execution !== zeroAddress)
      throw new Unsupported("Unsupported execution hook");
  }
  let validator: Address;
  let validatorHash: Hex;
  let build: AccountBuild;
  let authority: VerifiedAccount["authority"];
  if (family === "Safe7579") {
    if (
      !safe?.fallbackHandler ||
      safe.handlerAccountId !== accountId ||
      !safe.adapterEnabled ||
      !safe.adapterInitialized
    )
      throw new Unsupported("Missing Safe7579 adapter role or initialization");
    build = await checkSafe(
      client,
      implementation,
      safe.fallbackHandler,
      proxyHash,
    );
    if (safe.guard !== zeroAddress || safe.moduleGuard !== zeroAddress)
      throw new Unsupported("Unsupported or unreadable Safe guard");
    controls.hooks.validation = await client.readContract({
      ...target,
      functionName: "getPrevalidationHook",
      args: [9n],
    });
    if (controls.hooks.validation !== zeroAddress)
      throw new Unsupported("Unsupported Safe7579 validation hook");
    const threshold = Number(safe.threshold);
    if (
      !safe.owners ||
      !Number.isSafeInteger(threshold) ||
      threshold < 1 ||
      threshold > safe.owners.length ||
      new Set(safe.owners).size !== safe.owners.length ||
      safe.owners.some((a) => a === zeroAddress || a === sentinel)
    )
      throw new Unsupported("Invalid Safe owner configuration");
    if (requested === undefined)
      return {
        build,
        profile: {
          ...common,
          authority: "safe-owners",
          validator: null,
          signers: safe.owners,
          threshold,
        },
      };
    validator = getAddress(requested);
    if (
      validator === zeroAddress ||
      validator === sentinel ||
      !(await installed(validator))
    )
      throw new Unsupported("Requested Safe validator is not installed");
    validatorHash = k1Hash;
    authority = "safe-k1";
  } else {
    const expected = await implementationValidator(
      client,
      family,
      chainId,
      implementation,
      entryPoint,
    );
    build = expected.build;
    validatorHash = expected.validatorHash;
    if (family === "Kernel") {
      const root = await client.readContract({
        ...target,
        functionName: "rootValidator",
      });
      controls.rootValidator = root;
      if (!root.startsWith("0x01"))
        throw new Unsupported("Unsupported Kernel root validation type");
      validator = getAddress(sliceHex(root, 1));
      const [[nonce, hook], minimum, enabled] = await Promise.all([
        client.readContract({
          ...target,
          functionName: "validationConfig",
          args: [root],
        }),
        client.readContract({ ...target, functionName: "validNonceFrom" }),
        installed(validator),
      ]);
      controls.hooks.root = hook;
      if (!enabled || nonce < minimum || hook !== sentinel)
        throw new Unsupported(
          "Inactive Kernel root validator or unsupported hook",
        );
      authority = "kernel-ecdsa";
    } else {
      if (
        !expected.validator ||
        !(await client.readContract({
          ...target,
          functionName: "isInitialized",
          args: [],
        })) ||
        !isAddressEqual(
          await client.readContract({
            ...target,
            functionName: "getImplementation",
          }),
          implementation,
        )
      )
        throw new Unsupported("Uninitialized or inconsistent Nexus");
      validator = getAddress(expected.validator);
      authority = "nexus-k1";
    }
    if (
      (expected.validator && !isAddressEqual(expected.validator, validator)) ||
      (requested !== undefined && !isAddressEqual(requested, validator))
    )
      throw new Unsupported("Unsupported or mismatched validator");
  }
  await checkValidator(client, validator, validatorHash);
  const module = {
    address: validator,
    abi: stateAbi,
    args: [address],
  } as const;
  const [initialized, owner] = await Promise.all([
    client.readContract({ ...module, functionName: "isInitialized" }),
    client.readContract({
      ...module,
      functionName: family === "Kernel" ? "ecdsaValidatorStorage" : "getOwner",
    }),
  ]);
  if (!initialized || owner === zeroAddress)
    throw new Unsupported("Uninitialized validator or missing signer");
  return {
    build,
    profile: {
      ...common,
      authority,
      validator,
      signers: [owner],
      threshold: 1,
    },
  };
}

async function readProfile(
  rpc: PublicClient,
  chainId: number,
  address: Address,
  requested?: Address,
  signal?: AbortSignal,
) {
  const snapshot = await pinAccountReads(rpc, chainId, signal);
  const { client } = snapshot;
  const code = await readAccountCode(snapshot, address);
  const report = await observe(client, chainId, address, code);
  const controls: ObservedControls = {
    rootValidator: null,
    hooks: { execution: null, validation: null, root: null },
  };
  try {
    return {
      report,
      controls,
      snapshot,
      code,
      ...(await attest(client, report, controls, code, requested)),
      error: null,
    };
  } catch (error) {
    rethrowUnanswered(error);
    return {
      report,
      controls,
      snapshot,
      code,
      profile: null,
      build: null,
      error:
        error instanceof Unsupported
          ? error.message
          : "Could not verify account state",
    };
  }
}

/** Read-only report. Unrecognized deployments remain inspectable. */
export async function inspectAccount(
  rpc: PublicClient,
  chainId: number,
  address: Address,
  requestedValidator?: Address,
  signal?: AbortSignal,
) {
  const { report, controls, profile, build, error, snapshot, code } =
    await readProfile(rpc, chainId, address, requestedValidator, signal);
  signal?.throwIfAborted();
  const erc8286 = await inspectErc8286(snapshot, address, requestedValidator, {
    code,
    accountId: report.accountId,
  });
  const migration = await inspectProtocolMigration(snapshot, address, code);
  const safe = report.safe;
  const family = report.family ?? (safe ? "Safe" : null);
  const account = {
    address,
    family,
    verified: !!profile,
    implementation: safe?.singleton ?? report.implementation,
    ...controls,
    authority: profile?.authority ?? null,
    validator: profile?.validator ?? null,
    signers: profile?.signers ?? null,
    signerThreshold: profile?.threshold ?? null,
    owners: safe ? safe.owners : (profile?.signers ?? null),
    threshold: safe ? safe.threshold : (profile?.threshold.toString() ?? null),
    guards: {
      guard: safe?.guard ?? null,
      moduleGuard: safe?.moduleGuard ?? null,
    },
    fallbackHandler: safe?.fallbackHandler ?? null,
    fallbackSignatures: "unknown",
    modules: {
      executor: report.executor,
      adapterEnabled: safe?.adapterEnabled ?? null,
      adapterInitialized: safe?.adapterInitialized ?? null,
      otherModules: "unknown",
    },
    permissions: "unknown",
    upgrades: "unknown",
    recovery: "unknown",
    classical: !profile
      ? "unknown"
      : profile.authority === "safe-owners"
        ? "possible"
        : "present",
  };
  const { blocker, ...evidence } = migrationEvidence(
    build,
    safe?.threshold ?? null,
    safe?.owners?.length,
  );
  if (error) migration.blockers.push(error);
  if (blocker) migration.blockers.push(blocker);
  if (safe)
    migration.blockers.push(
      "Review native Safe owners, guards, enabled modules and fallback signatures separately from the adapter.",
    );
  if (family === "Kernel")
    migration.blockers.push(
      "Check Kernel root validation, permissions, hooks and nonce revocation.",
    );
  if (family === "Nexus")
    migration.blockers.push(
      "Review the built-in Nexus K1 validator, execution hook and other installed modules.",
    );
  migration.blockers.push(
    "Audit remaining classical signers, upgrade controllers and recovery paths.",
    "For a new address, plan separate migration of assets, roles and approvals.",
  );
  return {
    ...report,
    erc8286,
    migration: {
      ...migration,
      account,
      ...evidence,
      classification: profile
        ? "erc4337-only"
        : report.family
          ? "unverified"
          : "unknown",
    },
    verified: !!profile,
    verificationError: error,
    requestedValidator: requestedValidator ?? null,
    entryPointVersion: profile?.entryPointVersion ?? null,
    authority: profile?.authority ?? null,
    validator: profile?.validator ?? null,
    signers: profile?.signers ?? null,
    threshold: profile?.threshold ?? null,
  };
}

/** Re-read before signing and submission. Never substitute a different validator. */
export async function verifyAccount(
  rpc: PublicClient,
  chainId: number,
  address: Address,
  requestedValidator?: Address,
) {
  const { profile, error } = await readProfile(
    rpc,
    chainId,
    address,
    requestedValidator,
  );
  if (!profile) throw new ErrorException(error);
  return profile;
}
