import { chainLabel, ErrorException, isChainFailure } from "@evmcrispr/sdk";
import type { Category, CompileCtx, Operand } from "@evmcrispr/sdk/onchain";
import {
  coreCall,
  encodeChain,
  encodeCond,
  encodeNav,
  encodeOrElse,
  PAYLOAD_STEP,
  rawParam,
  staticCallParam,
  toWord,
  wordOpParam,
} from "@evmcrispr/sdk/onchain";
import type { Address, Hex } from "viem";
import {
  BaseError,
  encodeFunctionData,
  getChainContractAddress,
  parseAbi,
} from "viem";
import { call } from "viem/actions";
import { mainnet } from "viem/chains";
import { registryMap, requireAddress } from "./addresses";
import { dnsName } from "./permissionedResolver";
import { ensClient, registryAbi } from "./utils";

/**
 * Mainnet, or refuse.
 *
 * The plain faces resolve ENS through a dedicated mainnet client, which an
 * expression cannot do: a staticcall runs on whatever chain executes the
 * batch, and there is no way to ask mainnet from Gnosis. So an on-chain ENS
 * read is only meaningful on chain 1.
 *
 * Sepolia is refused too, even though it has a registry a staticcall could
 * reach. That is the point: the plain faces are mainnet-pinned, so a sepolia
 * registry answers about a DIFFERENT namespace — `@ens:owner(foo.eth)` and
 * `@ens:owner!(foo.eth)` would return two unrelated owners and both would
 * look right. Refusing is the only spelling that cannot silently lie.
 *
 * Previously this fell back to the mainnet registry LITERAL on any other
 * chain, which staticcalled an account with no code and surfaced as an
 * opaque revert at assertion time instead of an error at composition time.
 */
async function requireMainnet(ctx: CompileCtx, label: string): Promise<void> {
  const chainId = await ctx.module.getChainId();
  if (chainId !== 1) {
    throw new ErrorException(
      `ens: ${label} has no on-chain face on ${chainLabel(chainId)} — an assertion evaluates on the chain it runs on, and ENS cannot be read from there. Use the off-chain @ens: face, which resolves against mainnet at composition time.`,
    );
  }
}

/** The registry an on-chain face should address. */
export async function onchainRegistry(ctx: CompileCtx): Promise<Address> {
  await requireMainnet(ctx, "the registry");
  return requireAddress(registryMap, 1, "ENS");
}

/** A valid empty ABI `string`/`bytes` return: [0x20][0]. The `cond`
 *  fallback must match the winning branch's encoding, since the winning
 *  bytes pass through raw. */
export const EMPTY_DYNAMIC_RETURN: Hex = `0x${toWord(32n).slice(2)}${toWord(0n).slice(2)}`;

/**
 * The two-hop resolver read every record face shares (the `@addr!`
 * shape): `resolver(node)` on the registry, a `chain` hop into the
 * resolver with `callData`, and a `cond` that turns an unset resolver
 * into `emptyReturn` instead of a revert.
 */
export async function resolverGatedChain(
  ctx: CompileCtx,
  ensNode: Hex,
  callData: Hex,
  emptyReturn: Hex,
  cat: Category,
): Promise<Operand> {
  const registry = await onchainRegistry(ctx);
  const resolverParam = staticCallParam(
    registry,
    encodeFunctionData({
      abi: registryAbi,
      functionName: "resolver",
      args: [ensNode],
    }),
  );
  const gated = staticCallParam(
    ctx.core,
    encodeChain(resolverParam, [callData]),
  );
  return coreCall(
    ctx,
    encodeCond(
      wordOpParam(ctx, "eq", false, resolverParam, rawParam(toWord(0n))),
      rawParam(emptyReturn),
      gated,
    ),
    cat,
  );
}

/** OffchainLookup(address,string[],bytes,bytes4,bytes), of EIP-3668. */
const OFFCHAIN_LOOKUP = "0x556f1830";

/** Whether a contract answers a call by sending the client to a server. */
async function asksServer(
  ctx: CompileCtx,
  to: Address,
  data: Hex,
): Promise<boolean> {
  const client = await ensClient(ctx.module);
  try {
    // The client would ask the server by itself, and hide that it did.
    await call({ ...client, ccipRead: false }, { to, data });
    return false;
  } catch (err) {
    const lookup =
      err instanceof BaseError &&
      err.walk((e) => {
        const reason = (e as { data?: unknown }).data;
        return typeof reason === "string" && reason.startsWith(OFFCHAIN_LOOKUP);
      });
    if (lookup) return true;
    if (isChainFailure(err)) return false;
    throw err;
  }
}

/**
 * A record read through the Universal Resolver, the path every ENS client
 * takes: `resolve(dnsName, callData)` answers `(bytes result, address)`,
 * and `result` is exactly what the record call returns, so the operand
 * resolves to the same bytes a direct read of an ENS v1 resolver gave. It
 * reads ENSv2 names (whose resolvers only answer `resolve`) and ENS v1 names
 * (through their bridge) alike. A revert (no resolver) reads as
 * `emptyReturn`. A record kept on a server (CCIP-read) reverts too and would
 * read as if it were not set, so one that is there now is refused.
 */
export async function universalResolverRead(
  ctx: CompileCtx,
  helper: string,
  name: string,
  callData: Hex,
  emptyReturn: Hex,
  cat: Category,
): Promise<Operand> {
  await requireMainnet(ctx, "the Universal Resolver");
  const to = getChainContractAddress({
    chain: mainnet,
    contract: "ensUniversalResolver",
  });
  const data = encodeFunctionData({
    abi: universalResolverAbi,
    functionName: "resolve",
    args: [dnsName(name), callData],
  });
  if (await asksServer(ctx, to, data)) {
    throw new ErrorException(
      `${name} keeps this record on a server, which an assertion cannot ask: use @ens:${helper}, which asks it when the script is built`,
    );
  }
  const resolved = staticCallParam(to, data);
  const result = staticCallParam(
    ctx.core,
    encodeNav(resolved, "(bytes,address)", [0n, PAYLOAD_STEP]),
  );
  return coreCall(ctx, encodeOrElse(result, rawParam(emptyReturn)), cat);
}

const universalResolverAbi = parseAbi([
  "function resolve(bytes name, bytes data) view returns (bytes, address)",
]);
