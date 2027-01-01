import { defineValueHelper, read, when } from "@evmcrispr/sdk/onchain";
import type Governor from "..";
import { timelockAbi } from "../utils";

const STATES = ["Unset", "Waiting", "Ready", "Done"];

export default defineValueHelper<Governor>({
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
  value: ({ timelock, operationId }) => {
    const is = (state: string) =>
      read(timelock, timelockAbi, `isOperation${state}`, [operationId]);
    // One that is ready is pending too.
    return when(
      is("Done"),
      3n,
      when(is("Ready"), 2n, when(is("Pending"), 1n, 0n)),
    );
  },
  show: (state) => STATES[Number(state)],
});
