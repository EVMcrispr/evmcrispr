import { ErrorException, type ICommand } from "@evmcrispr/sdk";
import type Frames from "..";

/** Check the script's option names before defineCommand evaluates helpers
 * such as @balance. The SDK already rejects unknown names at that stage. */
export function requireOptions(
  command: ICommand<Frames>,
  required: readonly string[],
): ICommand<Frames> {
  const known = new Set(command.optDefs.map(({ name }) => name));
  return {
    ...command,
    async run(module, node, interpreters) {
      const names = node.opts.map(({ name }) => name);
      if (names.every((name) => known.has(name))) {
        const supplied = new Set(names);
        if (supplied.size !== names.length)
          throw new ErrorException(`Duplicate frames:${node.name} option`);
        if (required.some((name) => !supplied.has(name)))
          throw new ErrorException(
            `ERC-8286 requires ${required.map((name) => `--${name}`).join(", ")}`,
          );
      }
      return command.run(module, node, interpreters);
    },
  };
}
