import {
  defineCommand,
  encodeAction,
  fieldItem,
  phrase,
  tokenAmount,
} from "@evmcrispr/sdk";
import {
  allowanceCompletions,
  approvalsFor,
  getSmartCompileContext,
  isRuntimeValue,
  smartRead,
  snapshotSmartAmount,
} from "@evmcrispr/sdk/onchain";
import type Giveth from "..";
import { parseAmountOrMax } from "../utils/amounts";
import { requireGivpower, stakableBalance } from "../utils/givpower";
import { recordVirtual } from "../utils/ledger";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "stake",
  primaryCall: -1,
  description:
    "Stake GIV for GIVpower, approving the staking contract automatically when needed. Pass `max` as the amount to stake the full GIV balance; a zero amount does nothing. On Gnosis GIV is wrapped into gGIV through the GIVgarden (which auto-stakes it); on Optimism and Polygon zkEVM it is staked directly. Staked GIV earns GIVstream rewards and can be locked for more GIVpower.",
  args: [
    {
      name: "amount",
      type: ["command", "number"],
      runtime: true,
      description:
        "Amount of GIV to stake in base units (wei), or the keyword `max` for the full GIV balance (see @giveth:stakable)",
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
    {
      name: "no-approve",
      type: "bool",
      description: "Skip the automatic allowance check and approve action",
      deprecated: "Write `--allowance keep` instead.",
    },
  ],
  completions: {
    ...allowanceCompletions(),
    amount: () => [fieldItem("max")],
  },
  async run(module: Giveth, { amount }, { opts, interpreters, report }) {
    const parsed = parseAmountOrMax(amount);
    const { chainId, giv, deployment } = await requireGivpower(module);
    const owner = await module.getSender();

    const staked = await snapshotSmartAmount(
      module,
      parsed === "max"
        ? getSmartCompileContext(module)
          ? smartRead(module, giv, "balanceOf(address) returns (uint256)", [
              owner,
            ])
          : await stakableBalance(module, interpreters, chainId, giv, owner)
        : parsed,
    );
    if (staked === 0n) {
      return;
    }

    const spender =
      deployment.kind === "garden" ? deployment.garden! : deployment.lm;
    const approvals = await approvalsFor(
      module,
      { token: giv, owner, spender, amount: staked },
      opts,
    );

    const stakeAction =
      deployment.kind === "garden"
        ? encodeAction(spender, "wrap(uint256)", [staked])
        : encodeAction(spender, "stake(uint256)", [staked]);

    if (!isRuntimeValue(staked))
      recordVirtual(module, interpreters, chainId, owner, {
        giv: -staked,
        staked,
      });
    return report
      .task(phrase("Stake $amount", { amount: tokenAmount(giv, staked) }))
      .send("stake", [...approvals, stakeAction], { noun: "stake" });
  },
});
