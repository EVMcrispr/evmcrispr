import {
  defineCommand,
  ErrorException,
  encodeAction,
  Num,
  phrase,
  unwrap,
} from "@evmcrispr/sdk";
import { isRuntimeValue, type SmartAmount } from "@evmcrispr/sdk/onchain";
import type Superfluid from "..";
import { GDA_FORWARDER } from "../addresses";
import { requireCore } from "../utils/protocol";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "set-units",
  description:
    "Set a member's share units in a GDA pool (admin only). Units are plain unitless weights: a member with 3 units earns 3x what a member with 1 unit earns. Setting 0 removes the member from future distributions.",
  args: [
    {
      name: "units",
      type: "number",
      explicitZero: true,
      runtime: true,
      description: "New unit count for the member (0 removes them)",
    },
    { name: "to", type: "keyword" },
    {
      name: "member",
      type: "address",
      runtime: true,
      description: "Pool member",
    },
    { name: "in", type: "keyword" },
    {
      name: "pool",
      type: "address",
      runtime: true,
      description: "GDA pool address",
    },
  ],
  async run(
    module: Superfluid,
    { units, member: memberArg, pool: poolArg },
    { report },
  ) {
    const member = unwrap(memberArg);
    const pool = unwrap(poolArg);

    await requireCore(module);
    let parsed: SmartAmount;
    try {
      parsed = isRuntimeValue(units) ? units : Num(units).toBigInt();
    } catch {
      throw new ErrorException(`<units> must be a number, got ${units}`);
    }
    if (!isRuntimeValue(parsed) && (parsed < 0n || parsed > 2n ** 128n - 1n)) {
      throw new ErrorException("<units> must fit in uint128");
    }
    return report
      .task(
        phrase("Give $member $units units in the pool $pool", {
          member,
          units: isRuntimeValue(parsed) ? "its" : parsed,
          pool,
        }),
      )
      .send(
        "set the units",
        encodeAction(
          GDA_FORWARDER,
          "updateMemberUnits(address,address,uint128,bytes)",
          [pool, member, parsed, "0x"],
        ),
        { noun: "change" },
      );
  },
});
