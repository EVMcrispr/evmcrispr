import type { Module } from "@evmcrispr/sdk";
import { chainLabel, ErrorException, tokenLabel } from "@evmcrispr/sdk";
import type { Address } from "viem";
import { erc20Abi, zeroAddress } from "viem";
import { poolAbi, providerAbi } from "./abis";

/** An Aave-v3-style market: a display name plus the per-chain
 *  PoolAddressesProvider address book that anchors it. */
export interface AaveStyleMarket {
  name: string;
  providers: Record<number, Address>;
}

export interface ResolvedMarket {
  pool: Address;
  name: string;
  chainId: number;
  provider: Address;
}

/** Resolve once per operation. A fork or a provider upgrade can change
 * the pool even when the market name and chain id stay the same. */
export async function getMarket(
  module: Module,
  market: AaveStyleMarket,
  chainId: number,
): Promise<ResolvedMarket> {
  const provider = market.providers[chainId];
  if (!provider) {
    throw new ErrorException(
      `${market.name} is not available on ${chainLabel(chainId)}`,
    );
  }
  const client = await module.getClient();
  const pool = await client.readContract({
    address: provider,
    abi: providerAbi,
    functionName: "getPool",
  });
  if (pool === zeroAddress)
    throw new ErrorException(
      `No pool for ${market.name} on ${chainLabel(chainId)}`,
    );
  return { pool, name: market.name, chainId, provider };
}

/** Only price-dependent helpers need the oracle. */
export async function getOracle(module: Module, market: ResolvedMarket) {
  const oracle = await (await module.getClient()).readContract({
    address: market.provider,
    abi: providerAbi,
    functionName: "getPriceOracle",
  });
  if (oracle === zeroAddress)
    throw new ErrorException(
      `No price oracle for ${market.name} on ${chainLabel(market.chainId)}`,
    );
  return oracle;
}

/** Read a token's reserve data, failing clearly when it is not listed. */
export async function readReserve(
  module: Module,
  market: ResolvedMarket,
  token: Address,
) {
  const client = await module.getClient();
  const reserve = await client.readContract({
    address: market.pool,
    abi: poolAbi,
    functionName: "getReserveData",
    args: [token],
  });
  if (reserve.aTokenAddress === zeroAddress) {
    throw new ErrorException(
      `${await tokenLabel(module, token)} is not listed on ${market.name} on ${chainLabel(market.chainId)}`,
    );
  }
  return reserve;
}

/** Current variable debt of `account` in `token`, in base units. */
export async function readVariableDebt(
  module: Module,
  market: ResolvedMarket,
  account: Address,
  token: Address,
): Promise<bigint> {
  const reserve = await readReserve(module, market, token);
  const client = await module.getClient();
  return client.readContract({
    address: reserve.variableDebtTokenAddress,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [account],
  });
}
