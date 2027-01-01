import type { TransactionAction } from "@evmcrispr/sdk";
import {
  defineCommand,
  encodeAction,
  fieldItem,
  phrase,
  tokenAmount,
} from "@evmcrispr/sdk";
import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import type Giveth from "..";
import { parseAmountOrMax } from "../utils/amounts";
import { maxLockable, requireGivpower, unlessZero } from "../utils/givpower";
import { recordVirtual } from "../utils/ledger";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "unstake",
  description:
    "Unstake GIV from GIVpower: unwrap gGIV on Gnosis, withdraw from the staking contract on Optimism and Polygon zkEVM. Pass `max` as the amount to unstake everything the contract allows right now — staked GIV minus locks, where locks whose round already ended still count until giveth:unlock frees them (see @giveth:unlockable). A zero amount does nothing.",
  args: [
    {
      name: "amount",
      type: ["command", "number"],
      runtime: true,
      description:
        "Amount of GIV to unstake in base units (wei), or the keyword `max` for everything not locked",
    },
  ],
  completions: {
    amount: () => [fieldItem("max")],
  },
  async run(module: Giveth, { amount }, { interpreters, report }) {
    const parsed = parseAmountOrMax(amount);
    const { chainId, giv, deployment } = await requireGivpower(module);
    const account = await module.getSender();

    // The lm gates withdrawals on balance − totalAmountLocked, the same
    // bound it applies to lock — hence lockableBalance.
    const unstaked =
      parsed === "max"
        ? await maxLockable(module, interpreters, chainId, deployment, account)
        : parsed;
    if (unstaked === 0n) {
      return;
    }
    const send = (action: TransactionAction) =>
      report
        .task(phrase("Unstake $amount", { amount: tokenAmount(giv, unstaked) }))
        .send("unstake", unlessZero(module, action, unstaked), {
          noun: "unstake",
        });

    if (!isRuntimeValue(unstaked))
      recordVirtual(module, interpreters, chainId, account, {
        staked: -unstaked,
        giv: unstaked,
      });
    if (deployment.kind === "garden") {
      return send(
        encodeAction(deployment.garden!, "unwrap(uint256)", [unstaked]),
      );
    }
    return send(encodeAction(deployment.lm, "withdraw(uint256)", [unstaked]));
  },
});
