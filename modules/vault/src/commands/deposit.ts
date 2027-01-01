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

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "deposit",
  primaryCall: -1,
  description:
    "Deposit an exact amount of the underlying asset into an ERC-4626 vault, approving the vault automatically when needed. Works with any 4626-compliant vault such as sDAI, Morpho or Yearn v3. For ERC-7540 asynchronous vaults use vault:request-deposit instead.",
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
    { assets, vault: { value: vault } },
    { opts, report },
  ) {
    rejectNative(vault);
    if (await isAsyncDepositVault(module, vault)) {
      throw new ErrorException(
        "this vault uses asynchronous deposits (ERC-7540) — use vault:request-deposit / vault:claim-deposit",
      );
    }
    const amount = parseAmount(assets, module);
    const owner = await module.getSender();
    const receiver = unwrap(opts.to) ?? owner;
    const asset = await vaultAsset(module, vault);
    const action = encodeAction(
      vault,
      "deposit(uint256,address) returns (uint256)",
      [amount, receiver],
    );
    return report
      .task(
        phrase("Deposit $amount into the vault", {
          amount: tokenAmount(asset, amount),
        }),
      )
      .send(
        "deposit",
        [
          ...(await approvalsFor(
            module,
            { token: asset, owner, spender: vault, amount },
            opts,
          )),
          action,
        ],
        { noun: "deposit" },
      );
  },
});
