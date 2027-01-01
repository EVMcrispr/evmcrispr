import { ErrorException } from "../errors";
import type { NodesInterpreters } from "../types";

/**
 * Refuses a plain helper that reads the chain (`batchable: false`) where a
 * batch could have changed what it reads. Called before its arguments are
 * evaluated.
 *
 * An ordinary batch takes one only in the `set` commands it opens with. In a
 * smart batch, and in the body of a module's own command, whose reads the
 * script does not see, it is taken until the batch holds an action.
 */
export function checkBatchRead(
  { batchContext, origin }: NodesInterpreters,
  name: string,
): void {
  if (!batchContext) return;
  const byActions = batchContext.smart || origin?.kind === "module";
  if (!batchContext.hasActions && (byActions || !batchContext.openingOver))
    return;
  const batch = batchContext.name;
  throw new ErrorException(
    `helper @${name} reads on-chain state at batch-build time and cannot observe the effects of earlier actions in the same ${batch}; read it into a variable with \`set\` at the beginning of the ${batch}, before any other command, and use the variable instead`,
  );
}
