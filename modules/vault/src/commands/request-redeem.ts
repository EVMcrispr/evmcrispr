import {
  defineCommand,
  ErrorException,
  encodeAction,
  fieldItem,
  LONGEST_WAIT_SECONDS,
  words,
} from "@evmcrispr/sdk";
import {
  amountParam,
  getSmartCompileContext,
  isRuntimeValue,
} from "@evmcrispr/sdk/onchain";
import type Vault from "..";
import { requireAsyncRedeem, vaultShare } from "../erc7540";
import { requestReader } from "../follow";
import { parseAmountOrMax, rejectNative } from "../utils/amounts";
import { vaultShareBalance } from "../utils/smart";

export default defineCommand<Vault>({
  smartSupport: { kind: "runtime" },
  name: "request-redeem",
  description:
    "Request a redemption of shares from an ERC-7540 asynchronous vault. Pass `max` as the amount to request the full share balance. The shares are taken immediately; claim the assets with vault:claim-redeem once the request is fulfilled.",
  args: [
    {
      name: "shares",
      runtime: true,
      snapshot: true,
      type: ["command", "number"],
      description:
        "Amount of vault shares to redeem in base units (wei), or the keyword `max` for the full balance",
    },
    { name: "of", type: "command", description: "Keyword `of`" },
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
      description:
        "Controller of the request, entitled to claim it (defaults to the connected account)",
    },
  ],
  completions: {
    shares: () => [fieldItem("max")],
    of: () => [fieldItem("of")],
  },
  async run(module, { shares, of, vault }, { opts, report }) {
    if (of !== "of") {
      throw new ErrorException(`expected keyword "of", got "${of}"`);
    }
    rejectNative(vault);
    const parsed = parseAmountOrMax(shares, module);
    await requireAsyncRedeem(module, vault);
    const owner = await module.getSender();
    const controller = opts.controller ?? owner;
    const amount =
      parsed === "max" ? await vaultShareBalance(module, vault, owner) : parsed;
    if (!isRuntimeValue(amount) && amount <= 0n) {
      throw new ErrorException("nothing to redeem");
    }
    const action = encodeAction(
      vault,
      "requestRedeem(uint256,address,address) returns (uint256)",
      [amountParam(amount), controller, owner],
    );
    const task = report
      .task(
        words`Request a redemption of ${words.amount(() => vaultShare(module, vault), amount)} from the vault`,
      )
      .send("request the redemption", action, { noun: "request" });
    // A smart batch may take the controller from the chain.
    if (getSmartCompileContext(module) || isRuntimeValue(controller))
      return task;
    return task.wait(1, {
      read: (receipt, client) =>
        requestReader(client, vault, controller, "redeem", receipt),
      unread: "Requested. The vault does not say where it stands",
      // It is claimable when the vault's manager says: there is no date.
      atMost: LONGEST_WAIT_SECONDS,
      stillThere: "The request is still pending",
    });
  },
});
