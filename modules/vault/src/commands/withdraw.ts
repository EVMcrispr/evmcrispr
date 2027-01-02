import {
  defineCommand,
  ErrorException,
  encodeAction,
  fieldItem,
  phrase,
  tokenAmount,
  unwrap,
} from "@evmcrispr/sdk";
import { isRuntimeValue, parseAmountOrMax } from "@evmcrispr/sdk/onchain";
import type Vault from "..";
import { vaultAsset } from "../erc4626";
import { isAsyncRedeemVault } from "../erc7540";
import { rejectNative } from "../utils/amounts";
import { readVaultUint } from "../utils/smart";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "withdraw",
  description:
    "Withdraw an exact amount of the underlying asset from an ERC-4626 vault, burning the required shares. Pass `max` as the amount to withdraw everything available. For ERC-7540 asynchronous vaults use vault:request-redeem instead.",
  args: [
    {
      name: "assets",
      runtime: true,
      snapshot: true,
      type: ["command", "number"],
      description:
        "Amount of the underlying asset to withdraw in base units (wei), or the keyword `max` for everything available",
    },
    { name: "from", type: "keyword" },
    {
      name: "vault",
      type: "address",
      description: "ERC-4626 vault address",
    },
  ],
  opts: [
    {
      name: "to",
      type: "address",
      runtime: true,
      description:
        "Receiver of the withdrawn assets (defaults to the connected account)",
    },
  ],
  completions: { assets: () => [fieldItem("max")] },
  async run(
    module: Vault,
    { assets, vault: { value: vault } },
    { opts, report },
  ) {
    rejectNative(vault);
    if (await isAsyncRedeemVault(module, vault)) {
      throw new ErrorException(
        "this vault uses asynchronous redemptions (ERC-7540) — use vault:request-redeem / vault:claim-redeem",
      );
    }
    const parsed = parseAmountOrMax(assets, module);
    const owner = await module.getSender();
    const receiver = unwrap(opts.to) ?? owner;
    const amount =
      parsed === "max"
        ? await readVaultUint(module, vault, "maxWithdraw", [owner])
        : parsed;
    if (!isRuntimeValue(amount) && amount <= 0n) {
      throw new ErrorException("nothing to withdraw");
    }
    return report
      .task(
        phrase("Withdraw $amount from the vault", {
          amount: tokenAmount(() => vaultAsset(module, vault), amount),
        }),
      )
      .send(
        "withdraw",
        encodeAction(
          vault,
          "withdraw(uint256,address,address) returns (uint256)",
          [amount, receiver, owner],
        ),
        { noun: "withdrawal" },
      );
  },
});
