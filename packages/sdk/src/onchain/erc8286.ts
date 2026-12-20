import {
  type Address,
  decodeAbiParameters,
  encodeAbiParameters,
  type Hex,
  isAddress,
  isAddressEqual,
  keccak256,
  type PublicClient,
  padHex,
  parseAbi,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import { ErrorException, rethrowUnanswered } from "../errors";
import { pinAccountReads } from "./account-reads";
import { ERC7579_SINGLE_MODE, ERC7579_SMART_ABI } from "./smart-execution";

type Frame = { mode: number; flags: number };

const frameModes = {
  single: padHex("0x0201", { dir: "right" }),
  singleAtomic: padHex("0x0200", { dir: "right" }),
  batch: padHex("0x0301", { dir: "right" }),
  batchAtomic: padHex("0x0300", { dir: "right" }),
};

/** Derive ERC-8286 mode declarations from the final EIP-8141 frames.
 * The atomic flag links a frame to its successor, including a non-SENDER. */
export function requiredFrameModes(frames: readonly Frame[]): Hex[] {
  const multiple = frames.filter((frame) => frame.mode === 2).length > 1;
  const modes = new Set<Hex>();
  for (const [i, frame] of frames.entries()) {
    if (frame.mode !== 2) continue;
    const atomic = (frame.flags | (frames[i - 1]?.flags ?? 0)) & 4;
    modes.add(
      multiple
        ? atomic
          ? frameModes.batchAtomic
          : frameModes.batch
        : atomic
          ? frameModes.singleAtomic
          : frameModes.single,
    );
  }
  return [...modes];
}

type FrameSigner =
  | { scheme?: "secp256k1"; signer: Address }
  | { scheme: "leanSPHINCS"; signer: Hex };

function validSigner({ scheme, signer }: FrameSigner) {
  if (scheme === "leanSPHINCS")
    return (
      typeof signer === "string" &&
      /^0x[0-9a-fA-F]{72}$/.test(signer) &&
      !/^0x0+$/.test(signer)
    );
  return (
    (scheme === undefined || scheme === "secp256k1") &&
    isAddress(signer) &&
    signer !== zeroAddress
  );
}

/** Only a host may supply these pins, for reviewed direct deployments.
 * Pinning a proxy runtime cannot authenticate its implementation or signer. */
export interface Erc8286Profile {
  chainId: number;
  account: Address;
  accountId: string;
  accountCodeHash: Hex;
  route: 0 | 1;
  encoding: "abi" | "packed";
  validators: readonly (FrameSigner & {
    address: Address;
    codeHash: Hex;
    context: Hex;
    validatorData?: Hex;
  })[];
  defaultValidator?: Address;
}

export type Erc8286Selection = Omit<
  Erc8286Profile,
  "validators" | "defaultValidator"
> &
  FrameSigner & {
    validator: Address;
    validatorCodeHash: Hex;
    context: Hex;
    validatorData: Hex;
    modes: Hex[];
  };

type Snapshot = Awaited<ReturnType<typeof pinAccountReads>>;
const abi = [
  ...ERC7579_SMART_ABI,
  ...parseAbi([
    "function executionRoute() view returns (uint8)",
    "function supportsModule(uint256) view returns (bool)",
    "function supportsApprovalMode(uint8) view returns (bool)",
  ]),
] as const;

async function probe<T>(
  snapshot: Snapshot,
  read: Promise<T>,
): Promise<T | null> {
  try {
    const value = await read;
    snapshot.signal?.throwIfAborted();
    return value;
  } catch (error) {
    snapshot.signal?.throwIfAborted();
    rethrowUnanswered(error);
    return null;
  }
}

// This view is implementation-specific. Bound the raw result before ABI
// decoding and limit the number of installation reads it can trigger.
async function enumerate(client: PublicClient, address: Address) {
  const { data } = await client.call({
    to: address,
    data: toFunctionSelector("getFrameValidators()"),
  });
  if (!data || data.length > 2 + 64 * (2 + 32)) return null;
  const result = [{ type: "address[]" }] as const;
  const [addresses] = decodeAbiParameters(result, data);
  if (
    addresses.length > 32 ||
    addresses.includes(zeroAddress) ||
    new Set(addresses).size !== addresses.length ||
    // A decoder may accept a tuple or trailing words as a single array.
    encodeAbiParameters(result, [addresses]) !== data.toLowerCase()
  )
    return null;
  return addresses;
}

async function codeHash(snapshot: Snapshot, address: Address) {
  try {
    const code = await snapshot.client.getCode({ address });
    snapshot.signal?.throwIfAborted();
    return code && code !== "0x" ? keccak256(code) : null;
  } catch {
    snapshot.signal?.throwIfAborted();
    throw new ErrorException("Could not read runtime code");
  }
}

async function observe(
  snapshot: Snapshot,
  address: Address,
  requested?: Address,
  pins?: Erc8286Profile,
  known?: { code: Hex | undefined; accountId?: string | null },
) {
  const { client, chainId, blockNumber } = snapshot;
  const hash = known
    ? known.code && known.code !== "0x"
      ? keccak256(known.code)
      : null
    : await codeHash(snapshot, address);
  const target = { address, abi };
  const read = <T>(fn: () => Promise<T>) =>
    hash ? probe(snapshot, fn()) : null;
  const mode = (value: Hex) =>
    read(() =>
      client.readContract({
        ...target,
        functionName: "supportsExecutionMode",
        args: [value],
      }),
    );
  const [
    accountId,
    executionRoute,
    supportsModule11,
    supportsApprovalMode3,
    listed,
    single,
    singleAtomic,
    batch,
    batchAtomic,
  ] = await Promise.all([
    known?.accountId !== undefined
      ? known.accountId
      : read(() =>
          client.readContract({ ...target, functionName: "accountId" }),
        ),
    read(() =>
      client.readContract({ ...target, functionName: "executionRoute" }),
    ),
    read(() =>
      client.readContract({
        ...target,
        functionName: "supportsModule",
        args: [11n],
      }),
    ),
    read(() =>
      client.readContract({
        ...target,
        functionName: "supportsApprovalMode",
        args: [3],
      }),
    ),
    read(() => enumerate(client, address)),
    mode(frameModes.single),
    mode(frameModes.singleAtomic),
    mode(frameModes.batch),
    mode(frameModes.batchAtomic),
  ]);
  const addresses = [...(listed ?? [])];
  if (requested && !addresses.some((a) => isAddressEqual(a, requested)))
    addresses.push(requested);
  const validators = await Promise.all(
    addresses.map(async (validator, index) => {
      const context =
        pins?.validators.find((v) => isAddressEqual(v.address, validator))
          ?.context ?? "0x";
      const installed = await read(() =>
        client.readContract({
          ...target,
          functionName: "isModuleInstalled",
          args: [11n, validator, context],
        }),
      );
      // An extra requested validator is appended after the enumerated list.
      const enumerated = index < (listed?.length ?? 0);
      return { address: validator, context, installed, enumerated };
    }),
  );
  return {
    address,
    chainId,
    blockNumber,
    accountCodeHash: hash,
    accountId,
    executionRoute,
    supportsModule11,
    supportsApprovalMode3,
    modes: { single, singleAtomic, batch, batchAtomic },
    revertingSingle:
      executionRoute === 1 ? await mode(ERC7579_SINGLE_MODE) : null,
    requestedValidator: requested ?? null,
    enumerationComplete: listed !== null,
    validators,
  };
}

/** Observations only. An account's own claims do not establish trust. */
export function inspectErc8286(
  snapshot: Snapshot,
  address: Address,
  validator?: Address,
  known?: { code: Hex | undefined; accountId?: string | null },
) {
  return observe(snapshot, address, validator, undefined, known);
}

/** Check the host pins and the modes presented by this exact frame layout.
 * The caller must still rehearse the transaction before signing. */
export async function verifyErc8286(
  rpc: PublicClient,
  options: {
    chainId: number;
    account: Address;
    profile: Erc8286Profile;
    frames: readonly Frame[];
    validator?: Address;
    signal?: AbortSignal;
  },
): Promise<Erc8286Selection> {
  const { chainId, account, frames, signal } = options;
  // Capture every nested host pin before the first RPC read.
  const profile = structuredClone(options.profile);
  if (
    !profile ||
    profile.chainId !== chainId ||
    !isAddressEqual(profile.account, account) ||
    account === zeroAddress ||
    !profile.accountId ||
    (profile.route !== 0 && profile.route !== 1) ||
    (profile.encoding !== "abi" && profile.encoding !== "packed")
  )
    throw new ErrorException("Unsupported ERC-8286 profile");
  if (!profile.validators.every(validSigner))
    throw new ErrorException("Unsupported frame validator profile");
  const modes = requiredFrameModes(frames);
  if (!modes.length) throw new ErrorException("Missing SENDER frame");
  const requested = options.validator ?? profile.defaultValidator;
  const snapshot = await pinAccountReads(rpc, chainId, signal);
  const report = await observe(snapshot, account, requested, profile);
  if (
    !report.accountCodeHash ||
    report.accountCodeHash !== profile.accountCodeHash ||
    report.accountId !== profile.accountId
  )
    throw new ErrorException("Unrecognized ERC-8286 account deployment");
  if (report.executionRoute !== profile.route)
    throw new ErrorException("Unsupported ERC-8286 execution route");
  if (!report.supportsModule11)
    throw new ErrorException("Account does not support frame validators");
  if (!report.supportsApprovalMode3)
    throw new ErrorException("Account does not support approval mode 3");
  for (const name of Object.keys(frameModes) as (keyof typeof frameModes)[])
    if (modes.includes(frameModes[name]) && !report.modes[name])
      throw new ErrorException(`Unsupported SENDER execution mode ${name}`);
  if (profile.route === 1 && !report.revertingSingle)
    throw new ErrorException("Missing ERC-7579 single revert mode");
  if (
    !requested &&
    (!report.enumerationComplete || report.validators.length !== 1)
  )
    throw new ErrorException(
      "Missing or ambiguous frame validator, select a validator explicitly",
    );
  const validator = requested ?? report.validators[0].address;
  const pins = profile.validators.filter((v) =>
    isAddressEqual(v.address, validator),
  );
  const pin = pins[0];
  if (
    validator === zeroAddress ||
    pins.length !== 1 ||
    !/^0x([\da-f]{2})*$/i.test(pin.context) ||
    !/^0x([\da-f]{2})*$/i.test(pin.validatorData ?? "0x")
  )
    throw new ErrorException("Unsupported frame validator profile");
  if (
    !report.validators.find((v) => isAddressEqual(v.address, validator))
      ?.installed
  )
    throw new ErrorException("Selected frame validator is not installed");
  const validatorCodeHash = await codeHash(snapshot, validator);
  if (!validatorCodeHash || validatorCodeHash !== pin.codeHash)
    throw new ErrorException("Unrecognized frame validator deployment");
  return {
    chainId,
    account,
    accountId: report.accountId,
    accountCodeHash: report.accountCodeHash,
    route: profile.route,
    encoding: profile.encoding,
    validator,
    validatorCodeHash,
    context: pin.context,
    ...(pin.scheme === undefined ? {} : { scheme: pin.scheme }),
    signer: pin.signer,
    validatorData: pin.validatorData ?? "0x",
    modes,
  };
}
