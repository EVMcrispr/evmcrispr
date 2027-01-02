import {
  type Action,
  described,
  ErrorException,
  encodeAction,
  sameAddress,
} from "@evmcrispr/sdk";
import {
  assertParamAction,
  assertSmartComparison,
  constraint,
  type Expression,
  eq,
  getSmartCompileContext,
  ne,
  orStop,
  read,
  type SmartAmount,
  smartRead,
  snapshotSmartAmount,
  staticCallParam,
  when,
} from "@evmcrispr/sdk/onchain";
import type { Address } from "viem";
import { encodeFunctionData, maxUint256, zeroAddress } from "viem";
import { COMPOUND_V3 } from "../../addresses";
import { compounded } from "../../utils/rates";
import { knownToken, type LendingAdapter } from "../types";
import { cometAbi } from "./abis";
import { cometsOn, marketForBase, marketForToken } from "./market";

/** Follow the same first matching base as marketForBase. Only the
 * deployments on this chain are fixed when the script is built. */
async function readMarket(
  module: Parameters<typeof marketForBase>[0],
  chainId: number,
  token: Address | Expression,
) {
  const fixed = knownToken(token);
  if (fixed) return (await marketForBase(module, chainId, fixed)).comet;
  const selected = cometsOn(chainId).reduceRight<Address | Expression>(
    (rest, { comet }) =>
      when(eq(read(comet, cometAbi, "baseToken"), token), comet, rest),
    zeroAddress,
  );
  return orStop(
    selected,
    ne(selected, zeroAddress),
    "No CompoundV3 market for this base token",
    "revert",
  );
}

/**
 * Compound v3 (Comet). Each market lends a single base asset: borrowing is
 * withdrawing the base below a zero balance, repaying is supplying it back,
 * and every other listed asset is pure collateral (no interest, managed
 * automatically — hence no set-collateral, no e-mode, and no health factor;
 * use @lending:maxBorrow / @lending:debt instead).
 */
const compoundV3: LendingAdapter = {
  name: "CompoundV3",
  kind: "onchain",
  supports: (chainId) => chainId in COMPOUND_V3,

  async buildSupply(module, req) {
    const { deployment } = await marketForToken(module, req.chainId, req.token);
    const amount = req.amount as SmartAmount;
    const action = sameAddress(req.onBehalfOf, req.from)
      ? encodeAction(deployment.comet, "supply(address,uint256)", [
          req.token,
          amount,
        ])
      : encodeAction(deployment.comet, "supplyTo(address,address,uint256)", [
          req.onBehalfOf,
          req.token,
          amount,
        ]);
    return {
      approvalTarget: deployment.comet,
      approvalAmount: amount,
      actions: [action],
    };
  },

  async buildWithdraw(module, req) {
    const { deployment, isBase } = await marketForToken(
      module,
      req.chainId,
      req.token,
    );
    // maxUint256 withdraws the full supplied balance (base or collateral)
    // without flipping the position into a borrow.
    const amount = req.amount === "max" ? maxUint256 : req.amount;
    const actions: Action[] = [];
    // Comet uses the same method to withdraw savings and to open a loan.
    // Only the base token can be borrowed. Its max sentinel already stops
    // at the entire supplied balance.
    if (isBase && amount !== maxUint256) {
      const message =
        "CompoundV3 withdrawal exceeds the supplied balance. Use lending:borrow to borrow the base token.";
      const balance = {
        abi: cometAbi,
        functionName: "balanceOf",
        args: [req.from],
      } as const;
      if (getSmartCompileContext(module)) {
        const supplied = smartRead(
          module,
          deployment.comet,
          "balanceOf(address)",
          [req.from],
        );
        await assertSmartComparison(module, amount, "<=", supplied, message);
      } else if (req.batched && typeof amount === "bigint") {
        // Check inside the same transaction, after earlier calls and
        // after any delay between proposing and executing this batch.
        const supplied = staticCallParam(
          deployment.comet,
          encodeFunctionData(balance),
          [constraint("Gte", amount)],
        );
        actions.push(
          described(
            assertParamAction(supplied, message),
            "check the supplied balance",
          ),
        );
      } else {
        const supplied = await (await module.getClient()).readContract({
          address: deployment.comet,
          ...balance,
        });
        await assertSmartComparison(module, amount, "<=", supplied, message);
      }
    }
    const action = sameAddress(req.to, req.from)
      ? encodeAction(deployment.comet, "withdraw(address,uint256)", [
          req.token,
          amount,
        ])
      : encodeAction(deployment.comet, "withdrawTo(address,address,uint256)", [
          req.to,
          req.token,
          amount,
        ]);
    return { actions: [...actions, action] };
  },

  async buildBorrow(module, req) {
    if (!sameAddress(req.onBehalfOf, req.from)) {
      throw new ErrorException(
        "CompoundV3 does not support borrowing on behalf of another account",
      );
    }
    const { comet } = await marketForBase(module, req.chainId, req.token);
    // Borrowing is withdrawing the base asset beyond the supplied balance.
    return {
      actions: [
        encodeAction(comet, "withdraw(address,uint256)", [
          req.token,
          req.amount as SmartAmount,
        ]),
      ],
    };
  },

  async buildRepay(module, req) {
    const { comet } = await marketForBase(module, req.chainId, req.token);
    let amount: SmartAmount;
    let approvalAmount: SmartAmount;
    if (req.amount === "max") {
      if (!sameAddress(req.onBehalfOf, req.from)) {
        throw new ErrorException(
          "CompoundV3 does not accept `max` together with --on-behalf-of; pass an explicit amount",
        );
      }
      if (getSmartCompileContext(module)) {
        amount = await snapshotSmartAmount(
          module,
          smartRead(module, comet, "borrowBalanceOf(address)", [req.from]),
        );
        approvalAmount = amount;
      } else {
        const client = await module.getClient();
        const debt = await client.readContract({
          address: comet,
          abi: cometAbi,
          functionName: "borrowBalanceOf",
          args: [req.from],
        });
        if (debt === 0n) {
          throw new ErrorException(
            `no ${req.token} debt to repay on CompoundV3`,
          );
        }
        // supply(base, uint256.max) repays exactly the outstanding borrow;
        // the 0.1% buffer covers interest accrued between build and execution.
        amount = maxUint256;
        approvalAmount = debt + debt / 1000n + 1n;
      }
    } else {
      amount = req.amount;
      approvalAmount = req.amount;
    }
    // Repaying is supplying the base asset while in debt.
    const action = sameAddress(req.onBehalfOf, req.from)
      ? encodeAction(comet, "supply(address,uint256)", [req.token, amount])
      : encodeAction(comet, "supplyTo(address,address,uint256)", [
          req.onBehalfOf,
          req.token,
          amount,
        ]);
    return { approvalTarget: comet, approvalAmount, actions: [action] };
  },

  // No buildSetCollateral (collateral is automatic), no buildSetEmode, and
  // no healthFactor (Comet only exposes isBorrowCollateralized).

  async apy(module, chainId, token, side) {
    const comet = await readMarket(module, chainId, token);
    // Comet quotes per second, by how much of the market is borrowed.
    return compounded(
      read(
        comet,
        cometAbi,
        side === "supply" ? "getSupplyRate" : "getBorrowRate",
        [read(comet, cometAbi, "getUtilization")],
        { decimals: 18 },
      ),
    );
  },

  async maxBorrow(module, chainId, account, token) {
    const { comet } = await marketForBase(module, chainId, token);
    const client = await module.getClient();
    const ask = <T>(functionName: any, args?: any): Promise<T> =>
      client.readContract({
        address: comet,
        abi: cometAbi,
        functionName,
        args,
      }) as Promise<T>;

    const [numAssets, baseScale, basePriceFeed, borrowBalance] =
      await Promise.all([
        ask<number>("numAssets"),
        ask<bigint>("baseScale"),
        ask<Address>("baseTokenPriceFeed"),
        ask<bigint>("borrowBalanceOf", [account]),
      ]);
    const basePrice = await ask<bigint>("getPrice", [basePriceFeed]);
    if (basePrice === 0n) return 0n;

    // Borrowing capacity: sum of collateral balances valued at the oracle
    // price, discounted by each asset's borrow collateral factor (1e18).
    let capacity = 0n; // in the oracle's base currency (8 decimals)
    for (let i = 0; i < numAssets; i++) {
      const info = await ask<{
        asset: Address;
        priceFeed: Address;
        scale: bigint;
        borrowCollateralFactor: bigint;
      }>("getAssetInfo", [i]);
      const balance = await ask<bigint>("collateralBalanceOf", [
        account,
        info.asset,
      ]);
      if (balance === 0n) continue;
      const price = await ask<bigint>("getPrice", [info.priceFeed]);
      capacity +=
        (((balance * price) / info.scale) * info.borrowCollateralFactor) /
        10n ** 18n;
    }

    const capacityBase = (capacity * baseScale) / basePrice;
    return capacityBase > borrowBalance ? capacityBase - borrowBalance : 0n;
  },

  async debt(module, chainId, account, token) {
    const comet = await readMarket(module, chainId, token);
    return read(comet, cometAbi, "borrowBalanceOf", [account]);
  },
};

export default compoundV3;
