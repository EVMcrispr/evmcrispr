import { defineHelper, ErrorException } from "@evmcrispr/sdk";
import type { InputParam, ReadArg } from "@evmcrispr/sdk/onchain";
import {
  callReadOperand,
  coreCall,
  encodeCond,
  isLiveArg,
  rawParam,
  readTarget,
  staticCallParam,
  toWord,
} from "@evmcrispr/sdk/onchain";
import type { AbiFunction } from "viem";
import { getAbiItem, isHex } from "viem";
import type Governor from "..";
import { timelockAbi } from "../utils";

export default defineHelper<Governor>({
  name: "timelockOperationState",
  batchable: false,
  description:
    "State of a TimelockController operation: Unset, Waiting, Ready or Done.",
  compileDescription:
    "Returns the numeric OperationState (0 Unset, 1 Waiting, 2 Ready, 3 Done), not the name.",
  facesDiffer: "off-chain it is the name of the state, and on-chain its number",
  returnType: "string",
  args: [
    {
      name: "timelock",
      type: "address",
      description: "TimelockController address",
    },
    {
      name: "operationId",
      type: "bytes32",
      description: "Operation id (bound by governor:timelock-schedule)",
    },
  ],
  async run(module, { timelock, operationId }) {
    const client = await module.getClient();
    // getTimestamp encodes the state: 0 = unset, 1 = done, else the ETA
    const timestamp = await client.readContract({
      address: timelock,
      abi: timelockAbi,
      functionName: "getTimestamp",
      args: [operationId],
    });
    if (timestamp === 0n) return "Unset";
    if (timestamp === 1n) return "Done";
    const block = await client.getBlock();
    return timestamp <= block.timestamp ? "Ready" : "Waiting";
  },
  compile: async (ctx, node) => {
    if (node.args.length !== 2) {
      throw new ErrorException(
        "@timelockOperationState! expects (timelock operationId)",
      );
    }
    // Both the timelock and the operation id may be live.
    const timelock = await readTarget(
      ctx,
      "timelockOperationState!",
      node.args[0],
    );
    let id: ReadArg = node.args[1];
    if (!isLiveArg(ctx, node.args[1])) {
      const rawId = String(await ctx.interpreters.interpretNode(node.args[1]));
      if (!isHex(rawId) || rawId.length !== 66) {
        throw new ErrorException(
          `@timelockOperationState! operationId must be a bytes32 value, got ${rawId}`,
        );
      }
      id = { value: rawId };
    }
    const views: Record<string, InputParam> = {};
    for (const name of [
      "isOperationDone",
      "isOperationReady",
      "isOperationPending",
    ] as const) {
      const operand = await callReadOperand(
        ctx,
        timelock,
        getAbiItem({ abi: timelockAbi, name }) as AbiFunction,
        [id],
        "Bool",
      );
      views[name] = (operand as { param: InputParam }).param;
    }
    const view = (name: string) => views[name];
    // Nested lazy conds over the three state views, producing OZ's
    // numeric OperationState: cond(done, 3, cond(ready, 2,
    // cond(pending, 1, 0))) — Done = 3, Ready = 2, Waiting = 1
    // (pending but not ready), Unset = 0. The string names stay
    // off-chain; the numeric table lives in the helper's doc page.
    const inner = staticCallParam(
      ctx.core,
      encodeCond(
        view("isOperationPending"),
        rawParam(toWord(1n)),
        rawParam(toWord(0n)),
      ),
    );
    const middle = staticCallParam(
      ctx.core,
      encodeCond(view("isOperationReady"), rawParam(toWord(2n)), inner),
    );
    return coreCall(
      ctx,
      encodeCond(view("isOperationDone"), rawParam(toWord(3n)), middle),
      "Uint",
    );
  },
});
