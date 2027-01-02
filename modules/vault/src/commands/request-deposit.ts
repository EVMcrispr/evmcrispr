import {
  defineCommand,
  encodeAction,
  LONGEST_WAIT_SECONDS,
  phrase,
  tokenAmount,
  unwrap,
} from "@evmcrispr/sdk";
import {
  allowanceCompletions,
  approvalsFor,
  getSmartCompileContext,
  isRuntimeValue,
  parseAmount,
} from "@evmcrispr/sdk/onchain";
import type Vault from "..";
import { vaultAsset } from "../erc4626";
import { requireAsyncDeposit } from "../erc7540";
import { requestReader } from "../follow";
import { rejectNative } from "../utils/amounts";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "request-deposit",
  primaryCall: -1,
  description:
    "Request a deposit into an ERC-7540 asynchronous vault, approving the vault automatically when needed. The assets are taken immediately; claim the shares with vault:claim-deposit once the request is fulfilled.",
  args: [
    {
      name: "assets",
      runtime: true,
      snapshot: true,
      type: "number",
      description:
        "Amount of the underlying asset to deposit, in base units (wei)",
    },
    { name: "into", type: "keyword" },
    {
      name: "vault",
      type: "address",
      description: "ERC-7540 vault address",
    },
  ],
  opts: [
    {
      name: "controller",
      type: "address",
      runtime: true,
      snapshot: true,
      description:
        "Controller of the request, entitled to claim it (defaults to the connected account)",
    },
    {
      name: "allowance",
      type: ["command", "number"],
      runtime: true,
      description:
        "What to do with the token allowance: `increase` (default) adds what is spent to it, `exact` makes it just that, an amount makes it that amount, `unlimited` has no limit, `keep` leaves it as it is",
    },
  ],
  completions: allowanceCompletions(),
  async run(
    module: Vault,
    { assets, vault: { value: vault } },
    { opts, report },
  ) {
    rejectNative(vault);
    const amount = parseAmount(assets, module);
    await requireAsyncDeposit(module, vault);
    const owner = await module.getSender();
    const controller = unwrap(opts.controller) ?? owner;
    const asset = await vaultAsset(module, vault);
    const action = encodeAction(
      vault,
      "requestDeposit(uint256,address,address) returns (uint256)",
      [amount, controller, owner],
    );
    const actions = [
      ...(await approvalsFor(
        module,
        { token: asset, owner, spender: vault, amount },
        opts,
      )),
      action,
    ];
    const task = report
      .task(
        phrase("Request a deposit of $amount into the vault", {
          amount: tokenAmount(asset, amount),
        }),
      )
      .send("request the deposit", actions, { noun: "request" });
    // A smart batch may take the controller from the chain.
    if (getSmartCompileContext(module) || isRuntimeValue(controller))
      return task;
    return task.wait(1, {
      read: (receipt, client) =>
        requestReader(client, vault, controller, "deposit", receipt),
      unread: "Requested. The vault does not say where it stands",
      // It is claimable when the vault's manager says: there is no date.
      atMost: LONGEST_WAIT_SECONDS,
      stillThere: "The request is still pending",
    });
  },
});
