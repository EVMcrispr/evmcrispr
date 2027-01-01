import {
  type Address,
  bytesToHex,
  getAddress,
  getContractAddress,
  type Hex,
  hashDomain,
  hexToBytes,
  isAddressEqual,
  keccak256,
  type PublicClient,
  sliceHex,
  toHex,
} from "viem";
import { entryPoint07Address } from "viem/account-abstraction";

// Runtime hashes of the pinned builds in scripts/sync-smart-account-fixtures.ts.
// The offsets below are byte positions, including any leading zeroes of a value.
// Check each immutable against its intended value BEFORE clearing its bytes.
// All remaining bytes (including metadata) must match the pinned build exactly.
export class Unsupported extends Error {}
type Binding = [Hex, ...number[]];
function check(role: string, code: Hex, expected: Hex, ...bindings: Binding[]) {
  const bytes = hexToBytes(code);
  for (const [value, ...positions] of bindings) {
    const size = (value.length - 2) / 2;
    for (const start of positions) {
      if (
        bytesToHex(bytes.subarray(start, start + size)) !== value.toLowerCase()
      )
        throw new Unsupported(`${role} immutable mismatch`);
      bytes.fill(0, start, start + size);
    }
  }
  if (keccak256(bytes) !== expected)
    throw new Unsupported(`Unknown ${role} bytecode`);
}
async function codeAt(client: PublicClient, address: Address, role: string) {
  const code = await client.getCode({ address });
  if (!code || code === "0x") throw new Unsupported(`Missing ${role} code`);
  return code;
}
const safeL2Proxy141 =
  "0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c";
const proxyHashes = {
  Kernel: "0xaaa52c8cc8a0e3fd27ce756cc6b4e70c51423e9b597b11f32d3e49f8b1fc890d",
  Nexus: "0x37f47513090b87acd09e20f11f5536ac41e0a4403b6d782f4073e3cebfb263ab",
  Safe7579:
    "0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f",
} as const;
export function checkProxy(family: keyof typeof proxyHashes, code: Hex) {
  const hash = keccak256(code);
  if (
    hash !== proxyHashes[family] &&
    !(family === "Safe7579" && hash === safeL2Proxy141)
  )
    throw new Unsupported("Unknown proxy bytecode");
  return hash;
}

const firstChild = (from: Address) => getContractAddress({ from, nonce: 1n });
export async function checkEntryPoint(
  client: PublicClient,
  entryPoint: Address,
) {
  const creator = firstChild(entryPoint);
  const code = await codeAt(client, entryPoint, "EntryPoint");
  if (isAddressEqual(entryPoint, entryPoint07Address)) {
    check(
      "EntryPoint",
      code,
      "0x8db5ff695839d655407cc8490bb7a5d82337a86a6b39c3f0258aa6c3b582fc58",
    );
    check(
      "SenderCreator",
      await codeAt(client, creator, "SenderCreator"),
      "0x283c9d14378f5f4c4e24045b87d621d48443fa5b4af7dd7180a599b3756a7689",
    );
  } else {
    // Nexus's v0.7 build embeds the address of the first contract it creates.
    check(
      "EntryPoint",
      code,
      "0xec43a71ca55608a109638faa20feb15f8e25e716ea151a602a195c382872a29d",
      [creator, 2634, 9808],
    );
    check(
      "SenderCreator",
      await codeAt(client, creator, "SenderCreator"),
      "0xb2ebfe08d36f9b1c79d7d6a73f729a104d6c67969785648c4357c149111bc579",
    );
  }
}

// The two 1.5.0 singletons share a proxy but have different execution evidence.
export function safeBuild(proxyHash: Hex, hash: Hex) {
  if (
    proxyHash === safeL2Proxy141 &&
    hash ===
      "0xb1f926978a0f44a2c0ec8fe822418ae969bd8c3f18d61e5103100339894f81ff"
  )
    return "safel2-1.4.1-safe7579-1.0.0" as const;
  if (proxyHash === proxyHashes.Safe7579) {
    if (
      hash ===
      "0xdda019cbd7c867a533a2a86e5c53434fdc50b13122b5a5ddb4a8df61b31c20f2"
    )
      return "safe-1.5.0-safe7579-1.0.0" as const;
    if (
      hash ===
      "0x180193227186ccb85316c94db1f0d156ed932b14712cfaac78901899178572dc"
    )
      return "safel2-1.5.0-safe7579-1.0.0" as const;
  }
  throw new Unsupported("Unknown Safe singleton or proxy mismatch");
}

export async function checkSafe(
  client: PublicClient,
  singleton: Address,
  adapter: Address,
  proxyHash: Hex,
) {
  const build = safeBuild(
    proxyHash,
    keccak256(await codeAt(client, singleton, "Safe singleton")),
  );
  const util = firstChild(adapter);
  check(
    "Safe7579 adapter",
    await codeAt(client, adapter, "Safe7579 adapter"),
    "0xc13aace33937bd17e9f13cd4dbf11d2e143c774a2f53bc7f3cfc22706b87034f",
    [util, 5547, 6067, 6458, 8327, 10238, 16844, 17052, 18421, 18726],
  );
  check(
    "Safe7579DCUtil",
    await codeAt(client, util, "Safe7579DCUtil"),
    "0x82fdfe9fa24df2d8444d9b7b10151a89bb4625f88206d1b20aa0796f68577237",
  );
  return build;
}

export const k1Hash: Hex =
  "0x92e1a56640488abb13c1f7476453bed4dfb2e898a73c6e53d8640900b8e6fcfe";
const ecdsaHash: Hex =
  "0x9e654c05abcc5e6580469aaf7245ca54ce0f0ac9f6fe77f1d9ad782ca10e4b19";

// Published Ethereum deployments use different builds. Pin their entire
// runtimes including cached domains, EntryPoint and default validator.
// @zerodev/sdk 5.5.12, @zerodev/ecdsa-validator 5.4.9, @biconomy/abstractjs
// 2.0.3. Reproduce with keccak256(eth_getCode(address, "latest")) on chain 1.
// Both K1MeeValidator builds accept the plain UserOperation signature path.
const mainnet = [
  {
    family: "Kernel",
    build: "kernel-0.3.1-ethereum",
    implementation: "0xBAC849bB641841b44E965fB01A4Bf5F074f84b4D",
    hash: "0xad2237352b42b060ace06bf6b31d14409c4daadfe5e0e60a89221ab314849d41",
    validator: "0x845ADb2C711129d4f3966735eD98a9F09fC4cE57",
    validatorHash:
      "0x2f8b585e669feb673b21af5666d38b5a9ef3c361cf29a48299240fa97c890708",
  },
  {
    family: "Nexus",
    build: "nexus-1.2.0-ethereum-4f43",
    implementation: "0x000000004F43C49e93C970E84001853a70923B03",
    hash: "0xffca8a39c88af47fddef82c33d9fbfeb0898291da8882bce806e3734c7676e2d",
    validator: "0x00000000d12897DDAdC2044614A9677B191A2d95",
    validatorHash:
      "0x704bf1f6052002cf291365f28d74dd9009315fba60e13a494e0d831c15a3e12f",
  },
  {
    family: "Nexus",
    build: "nexus-1.2.0-ethereum-383e",
    implementation: "0x00000000383e8cBe298514674Ea60Ee1d1de50ac",
    hash: "0xc16c7e8fd8807629851899288cdddab9889a967724dc2a48ba615a96c142252a",
    validator: "0x0000000031ef4155C978d48a8A7d4EDba03b04fE",
    validatorHash:
      "0x2d710bd9ac4e0e53511041e5d1ca19a27935ce671a240470016b96d980d80fb2",
  },
] as const;

export async function implementationValidator(
  client: PublicClient,
  family: "Kernel" | "Nexus",
  chainId: number,
  implementation: Address,
  entryPoint: Address,
) {
  const code = await codeAt(client, implementation, "implementation");
  const published = mainnet.find(
    (p) =>
      p.family === family && isAddressEqual(p.implementation, implementation),
  );
  if (
    published &&
    chainId === 1 &&
    isAddressEqual(entryPoint, entryPoint07Address)
  ) {
    check("implementation", code, published.hash);
    return published;
  }
  const kernel = family === "Kernel";
  const domain = {
    name: family,
    version: kernel ? "0.3.1" : "1.2.0",
    chainId: BigInt(chainId),
    verifyingContract: implementation,
  };
  const separator = hashDomain({
    domain,
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "version", type: "string" },
        { name: "chainId", type: "uint256" },
        { name: "verifyingContract", type: "address" },
      ],
    },
  });
  const chain = toHex(chainId, { size: 32 });
  if (kernel) {
    check(
      "Kernel implementation",
      code,
      "0xc58ab50c5fd0479a9da1486aeb1f42dd6ef7523be90c02160f6574cdc2a0ba95",
      [
        entryPoint,
        944,
        1689,
        2111,
        2715,
        3610,
        4402,
        4774,
        4860,
        6185,
        6489,
        9396,
        11829,
      ],
      [separator, 17526],
      [implementation, 17571],
      [chain, 17594],
    );
    return {
      build: "kernel-0.3.1-fixture" as const,
      validator: null,
      validatorHash: ecdsaHash,
    };
  }
  // Nexus's built-in default validator is not in the optional module list.
  // Read its first occurrence, require every copy, then attest the module itself.
  const validator = getAddress(sliceHex(code, 8348, 8368));
  check(
    "Nexus implementation",
    code,
    "0x1d8f1dc564a88f0d3e16cce947c9384332394a956c98faa4beec3b6a79a5be0f",
    [
      entryPoint,
      972,
      1625,
      1807,
      3841,
      4048,
      4673,
      5011,
      5109,
      5824,
      5945,
      6242,
      8781,
    ],
    [implementation, 2251, 8732, 21275],
    [validator, 8348, 9660, 11303, 14466, 20058],
    [separator, 21230],
    [chain, 21298],
  );
  return {
    build: "nexus-1.2.0-fixture" as const,
    validator,
    validatorHash: k1Hash,
  };
}

export async function checkValidator(
  client: PublicClient,
  address: Address,
  expected: Hex,
) {
  check("validator", await codeAt(client, address, "validator"), expected);
}

export type AccountBuild =
  | ReturnType<typeof safeBuild>
  | Awaited<ReturnType<typeof implementationValidator>>["build"];
