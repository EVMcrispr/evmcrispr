import { ErrorException, encodeAction, sameAddress } from "@evmcrispr/sdk";
import {
  compileValue,
  type Expression,
  type ExpressionInput,
  getSmartCompileContext,
  gt,
  isRuntimeValue,
  mulDiv,
  ne,
  orStop,
  pow,
  read,
  runtimeValue,
  type SmartAmount,
  snapshotSmartAmount,
  when,
} from "@evmcrispr/sdk/onchain";
import type { Address } from "viem";
import { erc20Abi, maxUint256, zeroAddress } from "viem";
import { compoundedApr } from "../../utils/rates";
import { knownToken, type LendingAdapter } from "../types";
import { oracleAbi, poolAbi } from "./abis";
import type { AaveStyleMarket, ResolvedMarket } from "./market";
import { getMarket, getOracle, readReserve, readVariableDebt } from "./market";

// Stable-rate borrowing was removed in Aave v3.2; every market built from
// this factory runs 3.x (or a fork of it), so all borrows and repays are
// variable rate.
const VARIABLE_RATE = "2";
const REFERRAL_CODE = "0";

/**
 * Build a LendingAdapter for an Aave-v3-style market (Aave itself, Spark,
 * and other forks that keep the Pool ABI): everything is derived from the
 * market's PoolAddressesProvider address book.
 */
export function makeAaveStyleAdapter(
  name: string,
  providers: Record<number, Address>,
): LendingAdapter {
  const market: AaveStyleMarket = { name, providers };

  async function listed(
    module: Parameters<typeof readReserve>[0],
    resolved: ResolvedMarket,
    token: Address | Expression,
  ) {
    const fixed = knownToken(token);
    if (fixed) await readReserve(module, resolved, fixed);
    return (value: Expression) =>
      fixed
        ? value
        : orStop(
            value,
            ne(
              read(resolved.pool, poolAbi, "getReserveData", [token], {
                word: "aTokenAddress",
              }),
              zeroAddress,
            ),
            "The token is not listed in this market",
            "revert",
          );
  }

  async function debtValue(
    module: Parameters<typeof readReserve>[0],
    resolved: ResolvedMarket,
    account: ExpressionInput,
    token: Address | Expression,
  ) {
    const { pool } = resolved;
    const checked = await listed(module, resolved, token);
    // The debt token is read with the balance, so a market that changes it
    // before the assertion runs is followed.
    const debtToken = read(pool, poolAbi, "getReserveData", [token], {
      word: "variableDebtTokenAddress",
    });
    return checked(read(debtToken, erc20Abi, "balanceOf", [account]));
  }

  return {
    name,
    kind: "onchain",
    supports: (chainId) => chainId in providers,

    async buildSupply(module, req) {
      const resolved = await getMarket(module, market, req.chainId);
      const { pool } = resolved;
      if (!isRuntimeValue(req.token))
        await readReserve(module, resolved, req.token);
      const amount = req.amount as SmartAmount;
      return {
        approvalTarget: pool,
        approvalAmount: amount,
        actions: [
          encodeAction(pool, "supply(address,uint256,address,uint16)", [
            req.token,
            amount,
            req.onBehalfOf,
            REFERRAL_CODE,
          ]),
        ],
      };
    },

    async buildWithdraw(module, req) {
      const resolved = await getMarket(module, market, req.chainId);
      const { pool } = resolved;
      if (!isRuntimeValue(req.token))
        await readReserve(module, resolved, req.token);
      // maxUint256 makes the Pool burn the full aToken balance.
      const amount = req.amount === "max" ? maxUint256 : req.amount;
      return {
        actions: [
          encodeAction(
            pool,
            "withdraw(address,uint256,address) returns (uint256)",
            [req.token, amount, req.to],
          ),
        ],
      };
    },

    async buildBorrow(module, req) {
      const resolved = await getMarket(module, market, req.chainId);
      const { pool } = resolved;
      if (!isRuntimeValue(req.token))
        await readReserve(module, resolved, req.token);
      return {
        actions: [
          encodeAction(pool, "borrow(address,uint256,uint256,uint16,address)", [
            req.token,
            req.amount as SmartAmount,
            VARIABLE_RATE,
            REFERRAL_CODE,
            req.onBehalfOf,
          ]),
        ],
      };
    },

    async buildRepay(module, req) {
      const resolved = await getMarket(module, market, req.chainId);
      const { pool } = resolved;
      let amount: SmartAmount;
      let approvalAmount: SmartAmount;
      if (req.amount === "max") {
        // Aave rejects uint256.max repays on behalf of another account
        // (validation error 26): the debt owner must be the sender.
        if (!sameAddress(req.onBehalfOf, req.from)) {
          throw new ErrorException(
            `${name} does not accept \`max\` together with --on-behalf-of; pass an explicit amount`,
          );
        }
        const ctx = getSmartCompileContext(module);
        if (ctx) {
          const debt = await compileValue(
            ctx,
            await debtValue(module, resolved, req.from, req.token),
          );
          if (!isRuntimeValue(debt))
            throw new ErrorException("expected a runtime debt read");
          amount = await snapshotSmartAmount(
            module,
            runtimeValue(
              debt.param,
              { type: "uint256" },
              ctx.interpreters.batchContext!.smartState!.plan.salt,
            ),
          );
          approvalAmount = amount;
        } else {
          if (isRuntimeValue(req.onBehalfOf))
            throw new ErrorException("A live debtor requires a smart batch");
          const debt = await readVariableDebt(
            module,
            resolved,
            req.onBehalfOf,
            req.token,
          );
          if (debt === 0n) {
            throw new ErrorException(
              `no variable ${req.token} debt to repay on ${name}`,
            );
          }
          // The Pool pulls only the actual debt; the 0.1% buffer covers
          // interest accrued between build and execution and is never spent.
          amount = maxUint256;
          approvalAmount = debt + debt / 1000n + 1n;
        }
      } else {
        if (!isRuntimeValue(req.token))
          await readReserve(module, resolved, req.token);
        amount = req.amount;
        approvalAmount = req.amount;
      }
      return {
        approvalTarget: pool,
        approvalAmount,
        actions: [
          encodeAction(
            pool,
            "repay(address,uint256,uint256,address) returns (uint256)",
            [req.token, amount, VARIABLE_RATE, req.onBehalfOf],
          ),
        ],
      };
    },

    async buildSetCollateral(module, req) {
      const resolved = await getMarket(module, market, req.chainId);
      const { pool } = resolved;
      if (!isRuntimeValue(req.token))
        await readReserve(module, resolved, req.token);
      return {
        actions: [
          encodeAction(pool, "setUserUseReserveAsCollateral(address,bool)", [
            req.token,
            req.enabled,
          ]),
        ],
      };
    },

    async buildSetEmode(module, req) {
      const { pool } = await getMarket(module, market, req.chainId);
      return {
        actions: [
          encodeAction(pool, "setUserEMode(uint8)", [
            isRuntimeValue(req.categoryId)
              ? req.categoryId
              : String(req.categoryId),
          ]),
        ],
      };
    },

    async healthFactor(module, chainId, account) {
      const { pool } = await getMarket(module, market, chainId);
      return read(pool, poolAbi, "getUserAccountData", [account], {
        word: "healthFactor",
        decimals: 18,
      });
    },

    async apy(module, chainId, token, side) {
      const resolved = await getMarket(module, market, chainId);
      const { pool } = resolved;
      const checked = await listed(module, resolved, token);
      return checked(
        compoundedApr(
          read(pool, poolAbi, "getReserveData", [token], {
            word:
              side === "supply"
                ? "currentLiquidityRate"
                : "currentVariableBorrowRate",
            decimals: 27,
          }),
        ),
      );
    },

    async maxBorrowValue(module, chainId, account, token) {
      const resolved = await getMarket(module, market, chainId);
      const { pool } = resolved;
      const oracle = await getOracle(module, resolved);
      const checked = await listed(module, resolved, token);
      const fixed = knownToken(token);
      const scale = fixed
        ? 10n **
          BigInt(
            await (await module.getClient()).readContract({
              address: fixed,
              abi: erc20Abi,
              functionName: "decimals",
            }),
          )
        : pow(10n, read(token, erc20Abi, "decimals"));
      // What is left to borrow and the price are in the market's base currency
      // (8 decimals on every listed chain), so the units cancel.
      const available = read(pool, poolAbi, "getUserAccountData", [account], {
        word: "availableBorrowsBase",
      });
      const price = read(oracle, oracleAbi, "getAssetPrice", [token]);
      return checked(when(gt(price, 0n), mulDiv(available, scale, price), 0n));
    },

    async debt(module, chainId, account, token) {
      const resolved = await getMarket(module, market, chainId);
      return debtValue(module, resolved, account, token);
    },
  };
}
