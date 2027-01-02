import { ErrorException } from "../errors";
import type {
  CommandExpressionNode,
  ICommand,
  VariableIdentifierNode,
} from "../types";
import { NodeType } from "../types";
import { computeCommandArity } from "./arity";

/**
 * Whether `$name` as the first argument is still what the output of a command
 * is called, as it was before `> $name`, for a command that was released
 * so. A function tells when the line makes sense only so, from how many
 * arguments come after the name and which options there are.
 */
export type OutputWasFirst =
  | true
  | ((rest: number, has: (option: string) => boolean) => boolean);

/**
 * The line as its command reads it. What `> $name` names of one that gives
 * nothing by itself is what its call returns. A name that was the first
 * argument goes where it is written now, and is given too; a line that reads
 * both ways is the old one: what was a name must never become an input of a
 * transaction.
 */
export function outputAtEnd(
  c: CommandExpressionNode,
  cmd: Pick<ICommand, "argDefs" | "outputs" | "outputWasFirst">,
): { line: CommandExpressionNode; former?: string } {
  if (c.outputCapture && !cmd.outputs?.length) {
    const { outputCapture, outputLive, ...line } = c;
    return {
      line: {
        ...line,
        returnCapture: outputCapture,
        ...(outputLive ? { returnLive: outputLive } : {}),
      },
    };
  }
  const was = cmd.outputWasFirst;
  const [first, ...args] = c.args;
  if (!was || first?.type !== NodeType.VariableIdentifier) return { line: c };
  const fits = (given: typeof args) => {
    const { isError, missingBlockName } = computeCommandArity(
      cmd.argDefs,
      given,
    );
    return !isError && !missingBlockName;
  };
  if (!fits(args)) return { line: c };
  const name = (first as VariableIdentifierNode).value;
  if (c.outputCapture) {
    if (fits(c.args)) return { line: c };
    throw new ErrorException(
      `what ${c.name} gives is named twice: keep \`> ${c.outputCapture.map((slot) => (typeof slot === "string" ? `$${slot}` : "_")).join(" ")}\` and remove ${name}`,
    );
  }
  if (
    typeof was === "function" &&
    !was(args.length, (option) => c.opts.some((o) => o.name === option))
  )
    return { line: c };
  return {
    line: { ...c, args, outputCapture: [name.replace(/^\$/, "")] },
    former: name,
  };
}
