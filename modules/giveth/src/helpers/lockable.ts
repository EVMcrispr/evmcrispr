import { defineHelper, Num } from "@evmcrispr/sdk";
import { compileValue, readTarget, targetValue } from "@evmcrispr/sdk/onchain";
import type Giveth from "..";
import {
  lockableBalance,
  lockableValue,
  requireGivpower,
} from "../utils/givpower";

export default defineHelper({
  name: "lockable",
  batchable: false,
  description:
    "Staked GIV an account can lock or unstake now: what it staked minus its locks, ended ones not yet unlocked included (see @giveth:unlockable). It is what `lock max` locks.",
  returnType: "number",
  args: [
    {
      name: "account",
      type: "address",
      optional: true,
      description: "Account to inspect (defaults to the connected account)",
    },
  ],
  compileDescription:
    "Reads the stake and the locks on-chain when the block or the assertion runs, so it also counts what runs before it there. The account can be live.",
  async compile(ctx, node) {
    const { deployment } = await requireGivpower(ctx.module);
    const account = node.args[0]
      ? targetValue(await readTarget(ctx, "giveth:lockable!", node.args[0]))
      : await ctx.module.getConnectedAccount(true);
    return compileValue(ctx, lockableValue(deployment, account));
  },
  async run(module: Giveth, { account: accountArg }, { interpreters }) {
    const account = accountArg?.value;

    const { chainId, deployment } = await requireGivpower(module);
    const owner = account ?? (await module.getConnectedAccount(true));
    return Num.fromBigInt(
      await lockableBalance(module, interpreters, chainId, deployment, owner),
    );
  },
});
