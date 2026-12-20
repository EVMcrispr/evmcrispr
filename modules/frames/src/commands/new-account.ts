import {
  type Address,
  defineCommand,
  ErrorException,
  type TransactionAction,
  words,
} from "@evmcrispr/sdk";
import { encodeFunctionData } from "viem";
import type Frames from "..";
import { accountContracts, DETERMINISTIC_DEPLOYER } from "../addresses";
import { frameAccountFactoryAbi } from "../contracts/artifacts";
import { sendingChainId } from "../deploy";
import { saltValue } from "../salt";

export default defineCommand<Frames>({
  smartSupport: {
    kind: "incompatible",
    reason: "The account is created now, by a transaction of its own.",
  },
  name: "new-account",
  description:
    "Create the frame account of an owner (default `@me`) through the factory, and bind its address to <variable>. Idempotent: an existing account is only bound.",
  args: [
    {
      name: "variable",
      type: "variable",
      description: "Variable to bind the account address to",
    },
  ],
  opts: [
    {
      name: "owner",
      type: "address",
      description: "Owner whose signature the account accepts (default `@me`)",
    },
    {
      name: "salt",
      type: "number",
      description: "Which of the owner's accounts (default 0)",
    },
  ],
  async run(module, { variable }, { opts, report }) {
    const owner =
      (opts.owner as Address | undefined) ??
      (await module.getConnectedAccount(true));
    const salt = saltValue(opts.salt, "--salt");
    const chainId = await sendingChainId(module);
    const client = await module.getClient();
    const hasCode = async (address: Address) => {
      const code = await client.getCode({ address });
      return code !== undefined && code !== "0x";
    };

    // The implementation and the factory, once per chain, each only when it
    // is missing (a chain left half-deployed is resumed). Gas is the
    // wallet's estimate: state gas makes fixed limits a guess.
    const contracts = accountContracts(chainId);
    const [implementation, factory] = contracts.deploymentTransactions();
    const account = contracts.predictAccountAddress(owner, salt);
    const steps: {
      what: string;
      address: Address;
      tx: TransactionAction;
    }[] = [];
    if (!(await hasCode(contracts.implementation)))
      steps.push({
        what: "the account implementation",
        address: contracts.implementation,
        tx: implementation!,
      });
    if (!(await hasCode(contracts.factory)))
      steps.push({
        what: "the account factory",
        address: contracts.factory,
        tx: factory!,
      });
    // They are deployed through the deterministic deployer, put on a chain
    // that lacks it as contracts:install create2 puts it.
    if (steps.length && !(await hasCode(DETERMINISTIC_DEPLOYER))) {
      const { installKnownSets } = await import(
        "@evmcrispr/module-contracts/known"
      );
      await installKnownSets(module, report, ["create2"]);
    }
    if (!(await hasCode(account)))
      steps.push({
        what: "the account",
        address: account,
        tx: {
          to: contracts.factory,
          data: encodeFunctionData({
            abi: frameAccountFactoryAbi,
            functionName: "createAccount",
            args: [owner, salt],
          }),
        },
      });

    if (steps.length) {
      const task = report
        .task(words`Create the frame account of ${owner}`)
        .plan(steps.map(({ what }) => ({ title: words`create ${what}` })));
      for (const [step, { what, address, tx }] of steps.entries()) {
        await task.ask(words`create ${what}`, { ...tx, chainId }, { step });
        if (!(await hasCode(address)))
          throw new ErrorException(
            `${what} is not at ${address} after its creation was mined`,
          );
      }
      task.done(words`Account ${account}`);
    }

    module.setVariable(variable, account);
  },
});
