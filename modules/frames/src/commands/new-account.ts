import {
  type Address,
  defineCommand,
  ErrorException,
  type TransactionAction,
  words,
} from "@evmcrispr/sdk";
import { encodeFunctionData } from "viem";
import type Frames from "..";
import {
  DETERMINISTIC_DEPLOYER,
  deploymentTransactions,
  FACTORY_ADDRESS,
  IMPLEMENTATION_ADDRESS,
  predictAccountAddress,
} from "../addresses";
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
    const [implementation, factory] = deploymentTransactions();
    const account = predictAccountAddress(owner, salt);
    const steps: {
      what: string;
      address: Address;
      tx: TransactionAction;
    }[] = [];
    if (!(await hasCode(IMPLEMENTATION_ADDRESS)))
      steps.push({
        what: "the account implementation",
        address: IMPLEMENTATION_ADDRESS,
        tx: implementation!,
      });
    if (!(await hasCode(FACTORY_ADDRESS)))
      steps.push({
        what: "the account factory",
        address: FACTORY_ADDRESS,
        tx: factory!,
      });
    if (steps.length && !(await hasCode(DETERMINISTIC_DEPLOYER)))
      throw new ErrorException(
        `this chain has no deterministic deployer at ${DETERMINISTIC_DEPLOYER}, which the frame account contracts are deployed through`,
      );
    if (!(await hasCode(account)))
      steps.push({
        what: "the account",
        address: account,
        tx: {
          to: FACTORY_ADDRESS,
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
