import {
  type Address,
  concatHex,
  decodeAbiParameters,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  type Hex,
  hashTypedData,
  keccak256,
  type PublicClient,
  padHex,
  parseAbi,
  parseAbiParameters,
  recoverAddress,
  sliceHex,
  toFunctionSelector,
  toHex,
  zeroAddress,
  zeroHash,
} from "viem";

export const grantRoot =
  "0xbb1e849e7e38d370aa98a02edf7a105f3fde04c62117845bfbe7cac027038f00" as const;
export const revisionSlot = toHex(BigInt(grantRoot) + 1n, { size: 32 });
export const generationSlot = toHex(BigInt(grantRoot) + 2n, { size: 32 });

export const grantAbi = parseAbi([
  "function frameConfigVersion() view returns (uint256)",
  "function supportsFrameMode(bytes32 mode) view returns (bool)",
  "function isFrameValidatorInstalled(address validator,bytes context) view returns (bool)",
  "function frameValidatorState(address validator) view returns (uint256 revision,uint256 generation,bool active,bytes32 id,bytes32 contextHash,bytes32 configHash,bytes32 codeHash)",
]);
export const grantSelectors = grantAbi.map((item) => toFunctionSelector(item));
export const managerAbi = parseAbi([
  "function manage((uint8 action,address validator,bytes32 codeHash,bytes32 id,uint256 revision,uint256 expiry) change,bytes context,bytes data,bytes signatures)",
  "event GrantInstalled(address indexed validator,bytes32 indexed id,uint256 revision)",
  "event GrantRevoked(address indexed validator,bytes32 indexed id,uint256 revision,bool cleaned)",
  "event GrantsReset(uint256 revision,uint256 generation)",
]);
type Key = { address: Address; sign: (p: { hash: Hex }) => Promise<Hex> };
type Options = {
  context?: Hex;
  data?: Hex;
  signers?: readonly Key[];
  revision?: bigint;
  codeHash?: Hex;
  id?: Hex;
  expiry?: bigint;
};
const actionCode = { install: 1, revoke: 2, reset: 3 } as const;
const domain = (wallet: Address) => ({
  name: "FrameGrants",
  version: "1",
  chainId: 31337,
  verifyingContract: wallet,
});
const changes = parseAbiParameters(
  "uint8 profile,address helper,bytes32 helperHash,uint8 action,address validator,bytes32 codeHash,bytes32 id,bytes32 contextHash,bytes32 dataHash,uint256 revision,uint256 expiry",
);
const selections = parseAbiParameters(
  "uint8 profile,address validator,bytes32 id,bytes32 contextHash,uint256 revision,uint256 nonce,bytes32 operationHash",
);
const config = (owner: Address) =>
  encodeAbiParameters([{ type: "address" }], [owner]);

const discovery = parseAbi([
  "function grantManager(uint8 profile) view returns (address)",
  "function selectorConfig(bytes4 selector) view returns (address,address,bytes1)",
  "function getFallbackHandlerBySelector(bytes4 selector) view returns (bytes1,address)",
  "function executionRoute() view returns (uint8)",
  "function supportsApprovalMode(uint8 mode) view returns (bool)",
]);
const implSlot =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
async function runtime(client: PublicClient, address: Address) {
  const code = await client.getCode({ address });
  if (!code || code === "0x") throw Error("Unexpected grant deployment");
  return keccak256(code);
}
// Capture the original deployments once, while constructing the fixture.
export async function grantPins(
  client: PublicClient,
  extension: Address,
  implementation: Address,
  helper: Address,
) {
  return {
    extension,
    implementation,
    extensionHash: await runtime(client, extension),
    implementationHash: await runtime(client, implementation),
    helperHash: await runtime(client, helper),
  };
}
type Pins = Awaited<ReturnType<typeof grantPins>>;

async function checkProfile(
  client: PublicClient,
  wallet: Address,
  profile: number,
  helper: Address,
  pins: Pins,
) {
  const version = toFunctionSelector("frameConfigVersion()");
  const target = { address: wallet, abi: discovery };
  const extension =
    profile === 0
      ? (
          await client.readContract({
            ...target,
            functionName: "selectorConfig",
            args: [version],
          })
        )[1]
      : profile === 1
        ? (
            await client.readContract({
              ...target,
              functionName: "getFallbackHandlerBySelector",
              args: [version],
            })
          )[1]
        : sliceHex(
            (await client.getStorageAt({ address: wallet, slot: zeroHash })) ??
              "0x",
            12,
          );
  const batch = profile === 0 || profile === 4;
  if (getAddress(extension) !== getAddress(pins.extension)) return false;
  const word = async (to: Address, data: Hex, expected: Hex) =>
    (await client.call({ to, data })).data === padHex(expected).toLowerCase();
  if (
    !(await word(
      extension,
      encodeFunctionData({
        abi: discovery,
        functionName: "grantManager",
        args: [profile],
      }),
      helper,
    )) ||
    !(await word(wallet, version, "0x01")) ||
    !(await word(
      wallet,
      toFunctionSelector("executionRoute()"),
      batch ? "0x01" : "0x00",
    )) ||
    !(await word(
      wallet,
      encodeFunctionData({
        abi: discovery,
        functionName: "supportsApprovalMode",
        args: [3],
      }),
      "0x01",
    ))
  )
    return false;
  for (const prefix of ["0x0200", "0x0201", "0x0300", "0x0301"] as const) {
    const supported = prefix === "0x0201" || (!batch && prefix === "0x0300");
    if (
      !(await word(
        wallet,
        encodeFunctionData({
          abi: grantAbi,
          functionName: "supportsFrameMode",
          args: [padHex(prefix, { dir: "right" })],
        }),
        supported ? "0x01" : "0x00",
      ))
    )
      return false;
  }
  return true;
}

// Independent encoder and read-only selection oracle for disposable wallets.
// Existing SDK execution modes and host eligibility are unchanged.
export function grantKit(
  client: PublicClient,
  wallet: Address,
  profile: number,
  helper: Address,
  owners: readonly Key[],
  pins: Pins,
) {
  async function checkDeployment(recovery = false) {
    const pointer = await client.getStorageAt({
      address: wallet,
      slot: profile <= 1 ? implSlot : zeroHash,
    });
    const restored =
      profile >= 2 &&
      recovery &&
      pointer === padHex(pins.implementation).toLowerCase();
    const expected = profile <= 1 ? pins.implementation : pins.extension;
    if (
      (!restored && pointer !== padHex(expected).toLowerCase()) ||
      (await runtime(client, helper)) !== pins.helperHash ||
      (await runtime(client, pins.implementation)) !==
        pins.implementationHash ||
      (!recovery &&
        (await runtime(client, pins.extension)) !== pins.extensionHash)
    )
      throw Error("Unexpected grant deployment");
  }
  // Both replies are static tuples. Reject a fallback that returns an ABI
  // prefix followed by unexpected words, even if a decoder accepts it.
  const state = async (validator: Address) => {
    const data = encodeFunctionData({
      abi: grantAbi,
      functionName: "frameValidatorState",
      args: [validator],
    });
    const result = (await client.call({ to: wallet, data })).data;
    if (result?.length !== 2 + 7 * 64) throw Error("Invalid grant state");
    const decoded = decodeAbiParameters(grantAbi[3].outputs, result);
    if (
      encodeAbiParameters(grantAbi[3].outputs, decoded) !== result.toLowerCase()
    )
      throw Error("Noncanonical grant state");
    return decoded;
  };
  const installed = async (validator: Address, context: Hex = "0x") => {
    const data = encodeFunctionData({
      abi: grantAbi,
      functionName: "isFrameValidatorInstalled",
      args: [validator, context],
    });
    const result = (await client.call({ to: wallet, data })).data;
    if (result !== zeroHash && result !== padHex("0x01"))
      throw Error("Invalid grant membership");
    return result !== zeroHash;
  };
  const hashCode = async (address: Address) =>
    keccak256((await client.getCode({ address })) ?? "0x");
  async function action(
    kind: keyof typeof actionCode,
    validator: Address = zeroAddress,
    opts: Options = {},
  ) {
    const reset = kind === "reset";
    await checkDeployment(kind !== "install");
    const old =
      opts.revision === undefined ||
      (kind === "revoke" && (!opts.id || !opts.codeHash))
        ? await state(validator)
        : undefined;
    const context = opts.context ?? "0x";
    const data =
      opts.data ?? (kind === "install" ? config(owners[0].address) : "0x");
    const change = {
      action: actionCode[kind],
      validator,
      codeHash:
        opts.codeHash ??
        (reset
          ? zeroHash
          : kind === "revoke"
            ? old![6]
            : await hashCode(validator)),
      id: opts.id ?? (kind === "revoke" ? old![3] : zeroHash),
      revision: opts.revision ?? old![0],
      expiry: opts.expiry ?? (await client.getBlock()).timestamp + 3600n,
    };
    const hash = hashTypedData({
      domain: domain(wallet),
      types: { Change: changes },
      primaryType: "Change",
      message: {
        profile,
        helper,
        helperHash: pins.helperHash,
        ...change,
        contextHash: reset ? zeroHash : keccak256(context),
        dataHash: reset ? zeroHash : keccak256(data),
      },
    });
    const sorted = [...(opts.signers ?? owners)].sort((a, b) =>
      a.address.toLowerCase().localeCompare(b.address.toLowerCase()),
    );
    const signatures = concatHex(
      await Promise.all(sorted.map((k) => k.sign({ hash }))),
    );
    return {
      to: helper,
      operation: 1 as const,
      data: encodeFunctionData({
        abi: managerAbi,
        functionName: "manage",
        args: [change, context, data, signatures],
      }),
    };
  }
  async function select(
    validator: Address,
    signer: Key,
    context: Hex = "0x",
    configuration: Hex = config(owners[0].address),
    operationHash: Hex = keccak256(toHex("fixture selection")),
  ) {
    await checkDeployment();
    const invalid = async () => false;
    if (configuration.length !== 66) return invalid;
    const configured = getAddress(sliceHex(configuration, 12));
    if (
      config(configured).toLowerCase() !== configuration.toLowerCase() ||
      configured !== getAddress(signer.address)
    )
      return invalid;
    const nonce = async () =>
      BigInt(await client.getTransactionCount({ address: wallet }));
    const digest = (id: Hex, revision: bigint, nonce: bigint) =>
      hashTypedData({
        domain: domain(wallet),
        types: { Selection: selections },
        primaryType: "Selection",
        message: {
          profile,
          validator,
          id,
          contextHash: keccak256(context),
          revision,
          nonce,
          operationHash,
        },
      });
    const eligibleDigest = async () => {
      if (
        !(await checkDeployment()
          .then(() => checkProfile(client, wallet, profile, helper, pins))
          .catch(() => false))
      )
        return;
      const record = await state(validator).catch(() => undefined);
      if (!record) return;
      const [current, , active, grant, ctx, cfg, code] = record;
      if (
        !active ||
        cfg !== keccak256(configuration) ||
        !(await installed(validator, context).catch(() => false)) ||
        ctx !== keccak256(context) ||
        code !== (await hashCode(validator))
      )
        return;
      return digest(grant, current, await nonce());
    };
    const signed = await eligibleDigest();
    if (!signed) return invalid;
    const signature = await signer.sign({ hash: signed });
    return async () => {
      const hash = await eligibleDigest();
      if (hash !== signed) return false;
      return (await recoverAddress({ hash, signature })) === configured;
    };
  }
  return { state, installed, action, select };
}
