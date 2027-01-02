import {
  asCalls,
  collectBlock,
  defineCommand,
  ErrorException,
  phrase,
  withReceiptChecks,
} from "@evmcrispr/sdk";
import type { Hex } from "viem";
import { isHex, stringToHex } from "viem";
import type AragonOSx from "..";
import { DAO_ABI } from "../abis";
import { abiAction, failureMap, requiredCalls } from "../utils/encode";

const ZERO_CALL_ID = `0x${"0".repeat(64)}` as Hex;

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command opens a separate atomic execution context; nested atomic blocks are unsupported.",
  },
  name: "act",
  description:
    "Execute actions directly through the DAO (the caller needs EXECUTE_PERMISSION on it).",
  createsBatchContext: true,
  args: [{ name: "block", type: "block", description: "Actions to execute" }],
  opts: [
    {
      name: "call-id",
      type: "string",
      description: "bytes32 identifier attached to the execution (default 0x0)",
    },
    {
      name: "allow-failure-map",
      exactInteger: true,
      type: "number",
      description: "Bitmap of actions allowed to fail (default none)",
    },
  ],
  async run(module: AragonOSx, { block }, { opts, interpreters, report }) {
    const dao = module.requireCurrentDAO("act");

    // DAO.execute makes the calls: the DAO is `@sender` inside the block.
    const blockActions = await collectBlock(module, block, interpreters, {
      name: "act",
      sender: dao.address,
    });

    const osxActions = asCalls(blockActions, "act");
    const allowFailureMap = failureMap(
      opts["allow-failure-map"],
      osxActions.length,
    );
    if (allowFailureMap)
      report.warn(
        "Some calls may fail. Check the DAO execution receipt before relying on their results.",
      );

    let callId = ZERO_CALL_ID;
    if (opts["call-id"]?.value) {
      const raw = String(opts["call-id"]?.value);
      if (isHex(raw)) {
        if (raw.length > 66) {
          throw new ErrorException(`--call-id must fit in bytes32, got ${raw}`);
        }
        callId = `0x${raw.slice(2).padStart(64, "0")}` as Hex;
      } else {
        if (raw.length > 32) {
          throw new ErrorException(
            `--call-id must fit in bytes32, got "${raw}"`,
          );
        }
        callId = stringToHex(raw, { size: 32 });
      }
    }

    return report
      .task(phrase("Act as the DAO $address", { address: dao.address }))
      .send(
        "make the calls",
        withReceiptChecks(
          abiAction(dao.address, DAO_ABI, "execute", [
            callId,
            osxActions,
            allowFailureMap,
          ]),
          requiredCalls(blockActions, allowFailureMap),
        ),
        { noun: "execution" },
      );
  },
});
