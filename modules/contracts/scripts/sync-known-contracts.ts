#!/usr/bin/env bun
// Writes src/known/sets/<set>.json, the data `contracts:install` puts on a
// chain, from the contracts' mainnet creation transactions and, for `safe`,
// from the Safe module's CREATE2 set. Every address is recomputed from the
// data and compared with the canonical one before anything is written.
//
//   bun scripts/sync-known-contracts.ts [--rpc <mainnet rpc>]
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type Address,
  createPublicClient,
  getContractAddress,
  getCreate2Address,
  type Hex,
  http,
  isAddressEqual,
  keccak256,
  padHex,
  parseTransaction,
  recoverTransactionAddress,
  serializeTransaction,
  slice,
  toHex,
} from "viem";
import { getEndpoint, loadEnv } from "../../../scripts/anvil-config";
import { CONTRACTS as SAFE_CONTRACTS } from "../../safe/scripts/create2-contracts";
import { CREATE2_DEPLOYMENT } from "../../safe/src/addresses";
import {
  ARACHNID_DEPLOYER,
  type KnownContract,
  type KnownSet,
} from "../src/known/types";

const rpcIndex = process.argv.indexOf("--rpc");
await loadEnv();
// dRPC (archive) when VITE_DRPC_API_KEY is set; otherwise public RPCs,
// which keep different parts of history, asked in turn.
const drpc = getEndpoint(1);
const RPCS =
  rpcIndex > 0
    ? [process.argv[rpcIndex + 1]!]
    : drpc
      ? [drpc]
      : [
          "https://eth.drpc.org",
          "https://cloudflare-eth.com",
          "https://ethereum-rpc.publicnode.com",
        ];
const clients = RPCS.map((url) => createPublicClient({ transport: http(url) }));

async function getTransaction(hash: Hex) {
  for (const client of clients) {
    const tx = await client.getTransaction({ hash }).catch(() => undefined);
    if (tx) return tx;
  }
  throw new Error(`${hash}: no RPC returned it`);
}

/** Mainnet creations through the Arachnid deployer, by set, in deployment
 *  order. */
const MAINNET: Record<string, [name: string, address: Address, tx: Hex][]> = {
  "smart-batches": [
    [
      "ERC-8211 composable storage",
      "0x00008211dea1Aca67ac55fc44AE3bF88CF41281d",
      "0x2684381ea3d4c7056758f70db60fcff73075c173ec9ee90b107a98f7f7733839",
    ],
    [
      "ERC-8211 composable executor",
      "0x0000821108B5C9F3fe17E40811bE5b66DaF8f0e7",
      "0x26691c536ce25c7a3e0096b05b984a48c6484257b866beaf7e7452c0c85c885d",
    ],
  ],
  assertions: [
    [
      "Assertions core",
      "0xa55e47C835ACD377da79D57162117D9B5Ecf3496",
      "0x6e64b2c90f6b948c5b2b388cba512d1505b0a0f75f887edce5174097540f4caf",
    ],
    [
      "Assertions Operations",
      "0x09e4a7eF82674BaDD27a02E19f3D3e5a1903eA1f",
      "0x8194f7e5d2a731a7be8afd4b009fdb9e5c5dc255ef52deaf9da23b77542737e0",
    ],
    [
      "Assertions Collections",
      "0xc011ec7f6fAAaa37DE5923D2c6206C9597D16bc7",
      "0x3df32b3cc97c3ff5bac37e1b0bdb4954eeac7d37d2365db4789db7a61b1791d9",
    ],
    [
      "Assertions Expressions",
      "0xe5594e55aCa44ac271209612FA57866130edC9e5",
      "0x3fd67e877bce5226006967ce10ed8961e3986baa2a34d086a3f5308349f9b52d",
    ],
  ],
  entrypoint: [
    [
      "ERC-4337 EntryPoint v0.7",
      "0x0000000071727De22E5E9d8BAf0edAc6f37da032",
      "0x5c81ea86f6c54481d3e21c78675b4f1d985c1fa62b678dcdfdf7934ddd6e127e",
    ],
    [
      "ERC-4337 EntryPoint v0.8",
      "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108",
      "0xae4eafd1fd17e03b5200f6e2ecad4f669b41d9ba3a4fa0018e92cde985b33129",
    ],
  ],
  permit2: [
    [
      "Permit2",
      "0x000000000022D473030F116dDEE9F6B43aC78BA3",
      "0xf2f1fe96c16ee674bb7fcee166be52465a418927d124f5f1d231b36eae65d377",
    ],
  ],
};

async function fromMainnet(
  name: string,
  address: Address,
  hash: Hex,
): Promise<KnownContract> {
  const tx = await getTransaction(hash);
  if (tx.to && isAddressEqual(tx.to, ARACHNID_DEPLOYER)) {
    const salt = slice(tx.input, 0, 32);
    const initCode = slice(tx.input, 32);
    const predicted = getCreate2Address({
      from: ARACHNID_DEPLOYER,
      salt,
      bytecode: initCode,
    });
    if (!isAddressEqual(predicted, address))
      throw new Error(`${name}: the replay lands at ${predicted}`);
    return { name, address, kind: "create2", salt, initCode };
  }
  throw new Error(`${name}: ${hash} is not a call to the Arachnid deployer`);
}

/** Presigned creations: the mainnet one for Arachnid's deployer (keyless),
 *  the ones their authors publish for the others, at pinned commits. */
const MULTICALL3_README =
  "https://raw.githubusercontent.com/mds1/multicall3/b667d67ecfa5361a81e8f110234ce242613b0012/README.md";
const CREATEX_PRESIGNED =
  "https://raw.githubusercontent.com/pcaversaccio/createx/1d8f9e325e1b16d8fc5e69dd132bd7eb860ecb82/scripts/presigned-createx-deployment-transactions";

async function text(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.text();
}

async function presignedSources(): Promise<
  Record<string, [name: string, address: Address, raws: Hex[]]>
> {
  const arachnid = await getTransaction(
    "0xeddf9e61fb9d8f5111840daef55e5fde0041f5702856532cdbb5a02998033d26",
  );
  const arachnidRaw = serializeTransaction(
    {
      type: "legacy",
      nonce: 0,
      gas: arachnid.gas,
      gasPrice: arachnid.gasPrice,
      value: arachnid.value,
      data: arachnid.input,
    },
    { r: arachnid.r, s: arachnid.s, v: arachnid.v },
  );
  if (keccak256(arachnidRaw) !== arachnid.hash)
    throw new Error("Arachnid: the re-serialized transaction is not mainnet's");
  const readme = await text(MULTICALL3_README);
  const multicall = readme
    .slice(readme.indexOf("Below is the signed transaction"))
    .match(/```text\s+(0x[0-9a-fA-F]+)\s+```/)?.[1] as Hex | undefined;
  if (!multicall)
    throw new Error("Multicall3: no signed transaction in README");
  const createx: Hex[] = [];
  for (const gas of [3_000_000, 25_000_000, 45_000_000])
    createx.push(
      JSON.parse(
        await text(
          `${CREATEX_PRESIGNED}/signed_serialised_transaction_gaslimit_${gas}_.json`,
        ),
      ) as Hex,
    );
  return {
    create2: [
      "Arachnid CREATE2 deployer",
      "0x4e59b44847b379578588920cA78FbF26c0B4956C",
      [arachnidRaw],
    ],
    multicall3: [
      "Multicall3",
      "0xcA11bde05977b3631167028862bE2a173976CA11",
      [multicall],
    ],
    createx: ["CreateX", "0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed", createx],
  };
}

async function presigned(
  name: string,
  address: Address,
  raws: Hex[],
): Promise<KnownContract> {
  let signer: Address | undefined;
  const transactions = [];
  for (const raw of raws) {
    const tx = parseTransaction(raw);
    if (
      tx.type !== "legacy" ||
      tx.chainId !== undefined ||
      tx.to ||
      (tx.nonce !== undefined && tx.nonce !== 0)
    )
      throw new Error(`${name}: not a chain-independent nonce-0 creation`);
    const from = await recoverTransactionAddress({
      serializedTransaction: raw as never,
    });
    if (signer && !isAddressEqual(signer, from))
      throw new Error(`${name}: its transactions have different signers`);
    signer = from;
    const predicted = getContractAddress({ from, nonce: 0n });
    if (!isAddressEqual(predicted, address))
      throw new Error(`${name}: the presigned creation lands at ${predicted}`);
    transactions.push({
      gas: toHex(tx.gas!),
      cost: toHex(tx.gas! * tx.gasPrice! + (tx.value ?? 0n)),
      rawTransaction: raw,
    });
  }
  transactions.sort((a, b) => (BigInt(a.gas) < BigInt(b.gas) ? -1 : 1));
  return { name, address, kind: "presigned", signer: signer!, transactions };
}

function safe(): KnownContract[] {
  const salt = padHex("0x0", { size: 32 });
  const expected = new Set(
    Object.values(CREATE2_DEPLOYMENT).map((a) => a.toLowerCase()),
  );
  return SAFE_CONTRACTS.map(({ name, bytecode }) => {
    const address = getCreate2Address({
      from: ARACHNID_DEPLOYER,
      salt,
      bytecode,
    });
    if (!expected.has(address.toLowerCase()))
      throw new Error(`Safe ${name}: ${address} is not in CREATE2_DEPLOYMENT`);
    return {
      name: `Safe v1.5.0 ${name}`,
      address,
      kind: "create2" as const,
      salt,
      initCode: bytecode,
    };
  });
}

const out = resolve(import.meta.dir, "../src/known/sets");
mkdirSync(out, { recursive: true });
const sets: Record<string, KnownContract[]> = {};
for (const [set, [name, address, raws]] of Object.entries(
  await presignedSources(),
))
  sets[set] = [await presigned(name, address, raws)];
sets.safe = safe();
for (const [set, entries] of Object.entries(MAINNET)) {
  sets[set] = [];
  for (const [name, address, hash] of entries)
    sets[set].push(await fromMainnet(name, address, hash));
}
for (const [set, contracts] of Object.entries(sets)) {
  const data: KnownSet = { contracts };
  writeFileSync(`${out}/${set}.json`, `${JSON.stringify(data, null, 2)}\n`);
  console.log(
    `${set.padEnd(14)} ${contracts.map((c) => `${c.name} (${c.kind})`).join(", ")}`,
  );
}
