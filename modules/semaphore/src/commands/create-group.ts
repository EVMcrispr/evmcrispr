import {
  defineCommand,
  encodeAction,
  Num,
  phrase,
  unwrap,
} from "@evmcrispr/sdk";
import type Semaphore from "..";
import { readSemaphore, requireSemaphore } from "../utils/semaphore";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "create-group",
  description:
    "Create a Semaphore group on the canonical contract. Without --admin the transaction sender becomes the admin (correct through Safes and forwarders).",
  args: [],
  opts: [
    {
      name: "admin",
      type: "address",
      runtime: true,
      description: "Group admin (default: the transaction sender)",
    },
  ],
  outputs: [
    { name: "group", type: "number", description: "The id of the group" },
  ],
  async run(module: Semaphore, _, { opts, report, output }) {
    const adminValue = unwrap(opts.admin);
    const { address, chainId } = await requireSemaphore(module);
    const groupId = await readSemaphore(module, "groupCounter");
    // A group that doesn't exist yet has no event history: prime the member
    // cache so later scans only cover blocks after creation (this also keeps
    // scans tiny on forks whose upstream RPC caps getLogs ranges).
    const client = await module.getClient();
    module.setMemberCache(`${chainId}:${groupId}`, {
      members: [],
      lastBlock: await client.getBlockNumber(),
    });
    output("group", Num.fromBigInt(groupId));
    return report
      .task(phrase("Create group $group", { group: groupId }))
      .send(
        "create the group",
        adminValue !== undefined
          ? encodeAction(address, "createGroup(address)", [adminValue])
          : encodeAction(address, "createGroup()", []),
        { noun: "creation" },
      );
  },
});
