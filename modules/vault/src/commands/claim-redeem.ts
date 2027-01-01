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
import { requireAsyncRedeem } from "../erc7540";
import { rejectNative } from "../utils/amounts";
import { parseExact, parseRequestId } from "../utils/requests";
import { readVault7540Uint } from "../utils/smart";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "claim-redeem",
  description:
    "Claim the assets of a fulfilled ERC-7540 redemption request. Pass `max` as the amount to claim everything claimable. By default the amount is exact shares; pass --exact assets to claim an exact amount of assets instead.",
  args: [
    {
      name: "amount",
      runtime: true,
      snapshot: true,
      type: ["command", "number"],
      description:
        "Amount to claim in base units (wei) — shares by default, assets with --exact assets — or the keyword `max` for everything claimable",
    },
    { name: "from", type: "keyword" },
    {
      name: "vault",
      type: "address",
      description: "ERC-7540 vault address",
    },
  ],
  opts: [
    {
      name: "to",
      type: "address",
      runtime: true,
      description:
        "Receiver of the claimed assets (defaults to the connected account)",
    },
    {
      name: "controller",
      type: "address",
      runtime: true,
      description:
        "Controller of the request being claimed (defaults to the connected account; requires operator rights when it is not the sender)",
    },
    {
      name: "request-id",
      type: "number",
      runtime: true,
      description:
        "Request id, for vaults that key requests by id (defaults to 0, the controller-keyed convention)",
    },
    {
      name: "exact",
      type: "string",
      description:
        "Which amount is exact: `shares` (default, uses redeem) or `assets` (uses withdraw)",
    },
  ],
  completions: { amount: () => [fieldItem("max")] },
  async run(
    module: Vault,
    { amount, vault: { value: vault } },
    { opts, report },
  ) {
    rejectNative(vault);
    const exact = parseExact(opts, "shares");
    const requestId = parseRequestId(opts);
    const parsed = parseAmountOrMax(amount, module);
    await requireAsyncRedeem(module, vault);
    const owner = await module.getSender();
    const controller = unwrap(opts.controller) ?? owner;
    const receiver = unwrap(opts.to) ?? owner;
    const claimable =
      parsed === "max"
        ? exact === "shares"
          ? await readVault7540Uint(module, vault, "claimableRedeemRequest", [
              requestId,
              controller,
            ])
          : await readVault7540Uint(module, vault, "maxWithdraw", [controller])
        : parsed;
    if (!isRuntimeValue(claimable) && claimable <= 0n) {
      throw new ErrorException("nothing to claim");
    }
    const signature =
      exact === "shares"
        ? "redeem(uint256,address,address) returns (uint256)"
        : "withdraw(uint256,address,address) returns (uint256)";
    return report
      .task(
        exact === "shares"
          ? phrase("Claim the assets of $amount redeemed", {
              amount: tokenAmount(vault, claimable),
            })
          : phrase("Claim $amount from the vault", {
              amount: tokenAmount(() => vaultAsset(module, vault), claimable),
            }),
      )
      .send(
        "claim",
        encodeAction(vault, signature, [claimable, receiver, controller]),
        { noun: "claim" },
      );
  },
});
