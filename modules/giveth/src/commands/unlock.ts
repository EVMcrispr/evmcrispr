import {
  defineCommand,
  encodeAction,
  Num,
  phrase,
  unwrap,
} from "@evmcrispr/sdk";
import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import type Giveth from "..";
import { requireGivpower, roundLockedAmount } from "../utils/givpower";
import { recordVirtual, virtualOf } from "../utils/ledger";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "unlock",
  description:
    "Unlock GIV locks that ended at the given GIVpower round, making the tokens unstakeable again. Anyone can unlock for any account once the round is over; the round must be earlier than the current one (see @giveth:round).",
  args: [
    {
      name: "round",
      type: "number",
      runtime: true,
      description:
        "The round the locks ended at (must be earlier than the current round)",
    },
    {
      name: "account",
      type: "address",
      runtime: true,
      rest: true,
      description: "Accounts to unlock (defaults to the connected account)",
    },
  ],
  async run(module: Giveth, { round, account }, { interpreters, report }) {
    const { chainId, deployment } = await requireGivpower(module);
    const connected = await module.getSender();
    const accounts =
      account && account.length > 0 ? account.map(unwrap) : [connected];
    const action = encodeAction(deployment.lm, "unlock(address[],uint256)", [
      accounts,
      isRuntimeValue(round) ? round : Num(round),
    ]);

    // Virtual accounting only tracks the connected account (the one whose
    // balances gate later max amounts in the same script).
    if (
      !interpreters.batchContext?.smartState &&
      !interpreters.actionCallback &&
      accounts.some(
        (a) =>
          typeof a === "string" && a.toLowerCase() === connected.toLowerCase(),
      )
    ) {
      const index = Num(round).toBigInt();
      const key = `round:${index}` as const;
      if (
        !virtualOf(module, interpreters.batchContext, chainId, connected, key)
      ) {
        const freed = await roundLockedAmount(
          module,
          deployment,
          connected,
          index,
        );
        recordVirtual(module, interpreters, chainId, connected, {
          [key]: freed,
          locked: -freed,
          unlocked: freed,
        });
      }
    }

    return report
      .task(phrase("Unlock the GIVpower of round $round", { round }))
      .send("unlock", action, { noun: "unlock" });
  },
});
