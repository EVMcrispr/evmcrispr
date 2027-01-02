import { defineCommand, encodeAction, phrase, unwrap } from "@evmcrispr/sdk";
import { getSmartCompileContext } from "@evmcrispr/sdk/onchain";
import { isAddress } from "viem";
import type AccessControl from "..";
import { adminTransferReader } from "../follow";

export default defineCommand({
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
  async run(
    module: AccessControl,
    { contract: contractArg, newAdmin: newAdminArg },
    { report },
  ) {
    const contract = unwrap(contractArg);
    const newAdmin = unwrap(newAdminArg);

    const action = encodeAction(
      contract,
      "beginDefaultAdminTransfer(address)",
      [newAdmin],
    );
    const task = report
      .task(phrase("Transfer the admin role to $newAdmin", { newAdmin }))
      .send("start the transfer", action, { noun: "transfer" });
    // A smart batch may take them from the chain.
    if (
      getSmartCompileContext(module) ||
      typeof contract !== "string" ||
      !isAddress(contract) ||
      typeof newAdmin !== "string" ||
      !isAddress(newAdmin)
    )
      return task;
    return task.wait(1, {
      read: (_receipt, client) =>
        adminTransferReader(client, contract, newAdmin),
      unread: "Started. The contract does not say until when",
    });
  },
});
