import {
  defineCommand,
  ErrorException,
  encodeAction,
  phrase,
  tokenAmount,
  unwrap,
} from "@evmcrispr/sdk";
import {
  allowanceCompletions,
  approvalsFor,
  parseAmount,
} from "@evmcrispr/sdk/onchain";
import type Vault from "..";
import { vaultAsset } from "../erc4626";
import { isAsyncDepositVault } from "../erc7540";
import { rejectNative } from "../utils/amounts";
import { readVaultUint } from "../utils/smart";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "mint",
  primaryCall: -1,
  description:
    "Mint an exact amount of ERC-4626 vault shares, approving the vault for the required assets (previewMint, which rounds up) automatically when needed. For ERC-7540 asynchronous vaults use vault:request-deposit instead.",
  args: [
    {
      name: "shares",
      runtime: true,
      snapshot: true,
      type: "number",
      description: "Amount of vault shares to mint, in base units (wei)",
    },
    { name: "of", type: "keyword" },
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
      snapshot: true,
      description:
        "Receiver of the minted shares (defaults to the connected account)",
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
    { shares, vault: { value: vault } },
    { opts, report },
  ) {
    rejectNative(vault);
    if (await isAsyncDepositVault(module, vault)) {
      throw new ErrorException(
        "this vault uses asynchronous deposits (ERC-7540) — use vault:request-deposit / vault:claim-deposit",
      );
    }
    const amount = parseAmount(shares, module);
    const owner = await module.getSender();
    const receiver = unwrap(opts.to) ?? owner;
    const asset = await vaultAsset(module, vault);
    const required = await readVaultUint(module, vault, "previewMint", [
      amount,
    ]);
    const action = encodeAction(
      vault,
      "mint(uint256,address) returns (uint256)",
      [amount, receiver],
    );
    return report
      .task(
        phrase("Mint vault shares for $amount", {
          amount: tokenAmount(asset, required),
        }),
      )
      .send(
        "mint the shares",
        [
          ...(await approvalsFor(
            module,
            { token: asset, owner, spender: vault, amount: required },
            opts,
          )),
          action,
        ],
        { noun: "mint" },
      );
  },
});
