import type { Words } from "@evmcrispr/sdk";
import { defineCommand, encodeAction, words } from "@evmcrispr/sdk";
import { getSmartCompileContext } from "@evmcrispr/sdk/onchain";
import { isAddress } from "viem";
import type AccessControl from "..";
import { adminTransferReader } from "../follow";

export default defineCommand<AccessControl>({
  smartSupport: { kind: "runtime" },
  name: "begin-default-admin-transfer",
  description:
    "Start the delayed two-step transfer of the DEFAULT_ADMIN_ROLE on an AccessControlDefaultAdminRules contract.",
  args: [
    {
      name: "contract",
      type: "address",
      runtime: true,
      description: "AccessControlDefaultAdminRules contract address",
    },
    {
      name: "newAdmin",
      type: "address",
      runtime: true,
      description: "New default admin",
    },
  ],
  async run(module, { contract, newAdmin }, { report }) {
    const action = encodeAction(
      contract,
      "beginDefaultAdminTransfer(address)",
      [newAdmin],
    );
    const start = (title: Words | "Transfer the admin role") =>
      report
        .task(title)
        .send("start the transfer", action, { noun: "transfer" });
    // A smart batch may take them from the chain.
    if (
      getSmartCompileContext(module) ||
      !isAddress(contract) ||
      !isAddress(newAdmin)
    )
      return start("Transfer the admin role");
    return start(words`Transfer the admin role to ${newAdmin}`).wait(1, {
      read: (_receipt, client) =>
        adminTransferReader(client, contract, newAdmin),
      unread: "Started. The contract does not say until when",
    });
  },
});
