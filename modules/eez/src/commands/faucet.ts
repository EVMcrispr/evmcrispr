import {
  chainLabel,
  chainName,
  defineCommand,
  ErrorException,
  explorerLink,
  phrase,
  requireLive,
  webLink,
} from "@evmcrispr/sdk";
import type { Hex } from "viem";
import { createWalletClient, formatEther, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type Eez from "..";
import { EEZ_CHAINS } from "../constants";

const DEFAULT_AMOUNT = parseEther("0.1");

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.",
  },
  name: "faucet",
  batchable: false,
  description:
    "Send devnet ETH to an account from a pre-funded key set in $eez:faucetKey, so a fresh wallet can pay for gas on a devnet that has one (a local enclave). The faucet signs the transfer itself; nothing is asked of the connected wallet. The hosted ChiadoX testnet has no such key: its rollup is funded by bridging.",
  args: [
    {
      name: "recipient",
      type: "address",
      optional: true,
      description: "Account to fund (defaults to the connected account)",
    },
  ],
  opts: [
    {
      name: "amount",
      type: "number",
      description:
        "Amount to send in wei (default 0.1 ETH, enough for many transactions)",
    },
  ],
  async run(module: Eez, { recipient: recipientArg }, { opts, report }) {
    const recipient = recipientArg?.value;

    const chainId = await module.getChainId();
    const custom = module.getConfigBinding("faucetKey");
    const key = (custom ? String(custom) : EEZ_CHAINS[chainId]?.faucetKey) as
      | Hex
      | undefined;
    if (!key) {
      throw new ErrorException(
        `${chainLabel(chainId)} has no faucet — set $eez:faucetKey to a funded key to use one`,
      );
    }
    const to = recipient ?? (await module.getConnectedAccount());
    const amount =
      opts.amount !== undefined ? BigInt(String(opts.amount)) : DEFAULT_AMOUNT;

    const task = report.task(
      phrase("Faucet $amount ETH to $account", {
        amount: formatEther(amount),
        account: to,
      }),
    );
    if (report.simulation) {
      task.done("Nothing was sent: a simulation does not use the faucet");
      return;
    }
    requireLive(module, "Sending from the faucet");
    task.plan([{ title: "send it" }, { title: "wait for it to arrive" }]);
    const client = await module.getClient();
    // Filling it asks the chain several things, and the run may be cancelled
    // meanwhile: nothing is signed or sent after that.
    const live = () => requireLive(module, "Sending from the faucet");
    const hash = await task.work("send it", async (busy) => {
      busy("Sending");
      const wallet = createWalletClient({
        account: privateKeyToAccount(key),
        chain: client.chain,
        transport: module.getTransport(chainId),
      });
      const filled = await wallet.prepareTransactionRequest({
        to,
        value: amount,
        chain: client.chain ?? null,
      });
      live();
      const serializedTransaction = await wallet.signTransaction(
        filled as Parameters<typeof wallet.signTransaction>[0],
      );
      live();
      return wallet.sendRawTransaction({ serializedTransaction });
    });
    const link = explorerLink(chainId, "tx", hash);
    if (link) task.link("Transaction", link);
    const balance = await task.work("wait for it to arrive", async (busy) => {
      busy(
        phrase("Sent $transaction, waiting for it to arrive", {
          transaction: link ? webLink(link, hash) : hash,
        }),
      );
      const { status } = await client.waitForTransactionReceipt({
        hash,
        timeout: 90_000,
      });
      if (status !== "success")
        throw new ErrorException("Reverted: nothing was sent");
      return client.getBalance({ address: to });
    });
    task.done(
      phrase("$account now holds $balance ETH on $chain", {
        account: to,
        balance: formatEther(balance),
        chain: chainName(chainId),
      }),
    );
  },
});
