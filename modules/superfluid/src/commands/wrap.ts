import {
  defineCommand,
  ErrorException,
  encodeAction,
  phrase,
  tokenAmount,
  tokenSymbol,
} from "@evmcrispr/sdk";
import {
  allowanceCompletions,
  approvalsFor,
  parseAmount,
} from "@evmcrispr/sdk/onchain";
import { zeroAddress } from "viem";
import type Superfluid from "..";
import { requireCore } from "../utils/protocol";
import {
  getUnderlyingToken,
  isNativeSuperToken,
  isPureSuperToken,
  resolveSuperToken,
  toSuperTokenAmount,
} from "../utils/supertoken";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "wrap",
  primaryCall: -1,
  description:
    "Wrap an underlying token into its SuperToken (DAI to DAIx, native xDAI to xDAIx...), approving the SuperToken automatically when needed. The amount is in the underlying token's base units (e.g. 100e6 for 100 USDC); SuperTokens themselves are always 18 decimals.",
  args: [
    {
      name: "amount",
      snapshot: true,
      type: "number",
      runtime: true,
      description: "Amount to wrap, in the underlying token's base units",
    },
    { name: "into", type: "keyword" },
    {
      name: "token",
      type: "supertoken",
      description: "SuperToken symbol (e.g. USDCx) or address",
    },
  ],
  opts: [
    {
      name: "allowance",
      type: ["command", "number"],
      runtime: true,
      description:
        "What to do with the token allowance: `increase` (default) adds what is spent to it, `exact` makes it just that, an amount makes it that amount, `unlimited` has no limit, `keep` leaves it as it is",
    },
  ],
  completions: allowanceCompletions(),
  async run(module: Superfluid, { amount, token: tokenArg }, { opts, report }) {
    const token = String(tokenArg);

    const chainId = await requireCore(module);
    const superToken = await resolveSuperToken(module, token);
    const parsed = parseAmount(amount, module);

    if (isNativeSuperToken(chainId, superToken)) {
      return report
        .task(
          phrase("Wrap $amount into $superToken", {
            amount: tokenAmount(zeroAddress, parsed),
            superToken: tokenSymbol(superToken),
          }),
        )
        .send(
          "wrap",
          encodeAction(superToken, "upgradeByETH()", [], { value: parsed }),
          { noun: "wrap" },
        );
    }

    const underlying = await getUnderlyingToken(module, superToken);
    if (isPureSuperToken(underlying)) {
      throw new ErrorException(
        `${superToken} is a pure SuperToken with no underlying token to wrap`,
      );
    }

    const owner = await module.getSender();
    // upgrade() takes the 18-decimal SuperToken amount but pulls the
    // equivalent underlying amount, which is what the allowance covers.
    const superAmount = await toSuperTokenAmount(module, underlying, parsed);
    const action = encodeAction(superToken, "upgrade(uint256)", [superAmount]);
    return report
      .task(
        phrase("Wrap $amount into $superToken", {
          amount: tokenAmount(underlying, parsed),
          superToken: tokenSymbol(superToken),
        }),
      )
      .send(
        "wrap",
        [
          ...(await approvalsFor(
            module,
            { token: underlying, owner, spender: superToken, amount: parsed },
            opts,
          )),
          action,
        ],
        { noun: "wrap" },
      );
  },
});
