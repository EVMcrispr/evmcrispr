import {
  defineCommand,
  ErrorException,
  encodeAction,
  fieldItem,
  Num,
  phrase,
  tokenAmount,
  utcLabel,
} from "@evmcrispr/sdk";
import {
  getSmartCompileContext,
  isRuntimeValue,
  positiveRuntimeAmount,
} from "@evmcrispr/sdk/onchain";
import type Giveth from "..";
import { parseAmountOrMax } from "../utils/amounts";
import {
  lockableBalance,
  MAX_LOCK_ROUNDS,
  requireGivpower,
  unlockDate,
} from "../utils/givpower";
import { recordVirtual } from "../utils/ledger";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "lock",
  description:
    "Lock staked GIV for a number of GIVpower rounds (2 weeks each) to multiply its GIVpower. Pass `max` as the amount to lock all staked GIV that is not already locked; a zero amount does nothing. Locked GIV cannot be unstaked until the last round ends and it is unlocked.",
  args: [
    {
      name: "amount",
      type: ["command", "number"],
      runtime: true,
      description:
        "Amount of staked GIV to lock in base units (wei), or the keyword `max` for all staked GIV not already locked (see @giveth:lockable)",
    },
    {
      name: "rounds",
      type: "number",
      runtime: true,
      description: "Number of rounds to lock for (each round lasts 2 weeks)",
    },
  ],
  completions: {
    amount: () => [fieldItem("max")],
  },
  async run(module: Giveth, { amount, rounds }, { interpreters, report }) {
    const parsed = parseAmountOrMax(amount);
    if (parsed === "max" && getSmartCompileContext(module))
      throw new ErrorException(
        "max requires GIVpower lock storage that has no on-chain view; provide an explicit amount or a supported runtime expression",
      );
    const numRounds = isRuntimeValue(rounds)
      ? positiveRuntimeAmount(module, rounds)
      : Num(rounds).toBigInt();
    if (!isRuntimeValue(numRounds) && numRounds <= 0n) {
      throw new ErrorException("<rounds> must be greater than zero");
    }
    if (!isRuntimeValue(numRounds) && numRounds > MAX_LOCK_ROUNDS)
      throw new ErrorException(`<rounds> must be at most ${MAX_LOCK_ROUNDS}`);
    const { chainId, giv, deployment } = await requireGivpower(module);
    const account = await module.getSender();

    const locked =
      parsed === "max"
        ? await lockableBalance(
            module,
            interpreters.batchContext,
            chainId,
            deployment,
            account,
          )
        : parsed;
    if (locked === 0n) {
      return;
    }

    const action = encodeAction(deployment.lm, "lock(uint256,uint256)", [
      locked,
      numRounds,
    ]);
    if (!isRuntimeValue(locked))
      recordVirtual(module, interpreters, chainId, account, { locked });
    const amountText = tokenAmount(giv, locked);
    return report
      .task(
        isRuntimeValue(numRounds)
          ? phrase("Lock $amount", { amount: amountText })
          : phrase("Lock $amount for $rounds round$plural", {
              amount: amountText,
              rounds: numRounds,
              plural: numRounds === 1n ? "" : "s",
            }),
      )
      .send("lock", action, { noun: "lock" })
      .wait(0, {
        read: (receipt, client) => async () => {
          const until = await unlockDate(client, deployment, receipt, account);
          return {
            detail: until
              ? `Locked. It can be unlocked from ${utcLabel(until)}`
              : "Locked",
            end: "done",
          };
        },
        unread: "Locked",
      });
  },
});
